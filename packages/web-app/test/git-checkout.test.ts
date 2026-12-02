// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GitCheckoutIssue,
  type GitCheckoutPlan,
  type GitCheckoutResult,
} from '@glink/protocol/git';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { GitCheckoutError } from '../src/git/git-checkout-error.ts';
import GitCheckoutDialog from '../src/components/git/git-checkout-dialog.vue';
import CommitGraph from '../src/components/git/commit-graph.vue';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';

enableAutoUnmount(afterEach);
afterEach(() => vi.unstubAllGlobals());

const oldHead = 'a'.repeat(40);
const target = 'b'.repeat(40);
const suggestion = 'detached-backup-aaaaaaaa';
const unsafePlan: GitCheckoutPlan = {
  target,
  current: { head: oldHead },
  backupBranch: suggestion,
};
const commits = [oldHead, target].map((sha) => ({
  sha,
  parents: [],
  subject: `Commit ${sha[0]}`,
  author: 'Test',
  authoredAt: '2026-11-26T00:00:00Z',
}));

function openDialog(prepared: GitCheckoutPlan | Promise<GitCheckoutPlan> = unsafePlan) {
  const service = new GitService();
  const prepare = vi.spyOn(service, 'prepareCheckout')
    .mockImplementation(() => Promise.resolve(prepared));
  const execute = vi.fn<(input: unknown) => Promise<GitCheckoutResult>>()
    .mockResolvedValue({ head: target });
  const repo = new GitRepoService(service, 'C:/fixture');
  const wrapper = mount(GitCheckoutDialog, {
    attachTo: document.body,
    props: { target, execute },
    global: { provide: { [gitRepoServiceKey as symbol]: repo } },
  });
  return { wrapper, prepare, execute };
}

describe('Shared checkout protection dialog', () => {
  it('allows cancellation without executing checkout or creating a backup', async () => {
    /// @case Preflight requires a backup and the user chooses Cancel.
    /// @expect Show the proposed name but perform no mutation.
    const { wrapper, execute } = openDialog();
    await flushPromises();
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(true);
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe(suggestion);
    expect(wrapper.get('h2').text()).toBe('Create backup branch');
    expect(wrapper.text())
      .toContain('The current commit may be lost. Create a backup branch first.');
    expect(wrapper.text()).toContain(oldHead.slice(0, 8));
    expect(wrapper.text()).toContain(target.slice(0, 8));
    await wrapper.get('footer button').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(execute).not.toHaveBeenCalled();
    expect(wrapper.emitted('changed')).toBeUndefined();
  });

  it('keeps safe checkout silent during preflight, execution, and success', async () => {
    /// @case Both preflight and checkout take time, then checkout succeeds without needing backup.
    /// @expect Never open a modal while still executing once and reporting the new HEAD.
    const prepared = Promise.withResolvers<GitCheckoutPlan>();
    const finished = Promise.withResolvers<GitCheckoutResult>();
    const { wrapper, execute } = openDialog(prepared.promise);
    execute.mockReturnValueOnce(finished.promise);
    const dialog = wrapper.get<HTMLDialogElement>('dialog').element;
    expect(dialog.open).toBe(false);
    prepared.resolve({ target, current: { head: oldHead, branch: 'main' } });
    await flushPromises();
    expect(execute).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
    finished.resolve({ head: target });
    await flushPromises();
    expect(dialog.open).toBe(false);
    expect(wrapper.emitted('checkedOut')).toEqual([[{ head: target }]]);
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('opens the diagnostic only after preflight fails', async () => {
    /// @case Silent preflight fails before a checkout can be sent.
    /// @expect Show the failure without sending a mutation; allow the user to close it.
    const prepared = Promise.withResolvers<GitCheckoutPlan>();
    const { wrapper, execute } = openDialog(prepared.promise);
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(false);
    prepared.reject(new Error('Repository is unavailable'));
    await flushPromises();
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(true);
    expect(wrapper.get('[role="alert"]').text()).toContain('Repository is unavailable');
    expect(execute).not.toHaveBeenCalled();
    await wrapper.get('footer button').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('opens a failed silent checkout and retries only after an explicit recheck', async () => {
    /// @case Safe preflight succeeds but Git refuses checkout because files would be overwritten.
    /// @expect Show the conflict and retry only when the user chooses to continue.
    const { wrapper, execute } = openDialog({ target, current: { head: oldHead, branch: 'main' } });
    execute.mockRejectedValueOnce(new GitCheckoutError('local.txt would be overwritten', {
      issue: GitCheckoutIssue.failed,
    }));
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(false);
    await flushPromises();
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(true);
    expect(wrapper.get('[role="alert"]').text()).toContain('local.txt');
    expect(execute).toHaveBeenCalledOnce();
    expect(wrapper.emitted('close')).toBeUndefined();
    const recheck = wrapper.findAll('footer button')
      .find((button) => button.text() === 'Check again and continue')!;
    await recheck.trigger('click');
    await flushPromises();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('abandons silent preflight when its view is unmounted', async () => {
    /// @case The view closes while silent preflight is pending, then the read finishes late.
    /// @expect Abort the read without starting checkout or opening a diagnostic after unmount.
    const prepared = Promise.withResolvers<GitCheckoutPlan>();
    const { wrapper, prepare, execute } = openDialog(prepared.promise);
    const signal = prepare.mock.calls[0][2]!;
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(false);
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    prepared.resolve(unsafePlan);
    await flushPromises();
    expect(execute).not.toHaveBeenCalled();
    expect(wrapper.emitted('checkedOut')).toBeUndefined();
  });

  it('automatically executes safe checkout without requesting backup confirmation', async () => {
    /// @case A surviving reference or the target protects the current commit.
    /// @expect Invoke the supplied checkout action once without a backup and report success.
    const { wrapper, execute } = openDialog({ target, current: { head: oldHead, branch: 'main' } });
    await flushPromises();
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      target,
      expected: { head: oldHead, branch: 'main' },
      backupBranch: undefined,
    });
    expect(wrapper.emitted('checkedOut')).toEqual([[{ head: target }]]);
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(wrapper.find('input').exists()).toBe(false);
  });

  it('shows an inline collision error and retries the edited name', async () => {
    /// @case The proposed branch is taken while the dialog is open, then the user edits its name.
    /// @expect Show the error on the input and submit the corrected name only on confirmation.
    const { wrapper, execute } = openDialog();
    execute.mockRejectedValueOnce(new GitCheckoutError('分支名已存在，请重新输入。', {
      issue: GitCheckoutIssue.branchExists,
    }));
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true');
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe(suggestion);
    expect(wrapper.get('#checkout-branch-error').text()).toContain('分支名已存在');
    expect(wrapper.emitted('close')).toBeUndefined();
    await wrapper.get('input').setValue(`${suggestion}-2`);
    expect(wrapper.find('#checkout-branch-error').exists()).toBe(false);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(execute).toHaveBeenLastCalledWith({
      target,
      expected: { head: oldHead },
      backupBranch: `${suggestion}-2`,
    });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('blocks cancellation and duplicate execution while mutation is running', async () => {
    /// @case The user confirms a backup and checkout takes time to finish.
    /// @expect Disable cancellation and submission until the single mutation settles.
    const { wrapper, execute } = openDialog();
    let finish!: (value: GitCheckoutResult) => void;
    execute.mockImplementationOnce(() => new Promise((fulfill) => {
      finish = fulfill;
    }));
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    const event = new Event('cancel', { cancelable: true });
    wrapper.get('dialog').element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(wrapper.get('footer button').attributes('disabled')).toBeDefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
    finish({ head: target });
    await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('reports both the retained backup and Git diagnostic when checkout fails', async () => {
    /// @case The backup succeeds but local files prevent the switch.
    /// @expect Keep the dialog open with the backup name and conflict details, and request refresh.
    const { wrapper, execute } = openDialog();
    execute.mockRejectedValueOnce(new GitCheckoutError('local.txt would be overwritten', {
      issue: GitCheckoutIssue.failed,
      backupBranch: suggestion,
    }));
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('h2').text()).toBe('Could not check out commit');
    expect(wrapper.text()).toContain(`Backup branch ${suggestion} was created`);
    expect(wrapper.get('[role="alert"]').text()).toContain('local.txt');
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.find('input').exists()).toBe(false);
  });

  it('rechecks a changed HEAD and requires confirmation for the new backup', async () => {
    /// @case Another client changes HEAD before confirmation; the user explicitly rechecks.
    /// @expect Never retry the stale operation and display a fresh backup name for the new HEAD.
    const { wrapper, prepare, execute } = openDialog();
    execute.mockRejectedValueOnce(new GitCheckoutError('当前 HEAD 已变化', {
      issue: GitCheckoutIssue.stateChanged,
    }));
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    const newHead = 'c'.repeat(40);
    prepare.mockResolvedValueOnce({
      target,
      current: { head: newHead },
      backupBranch: 'detached-backup-cccccccc',
    });
    const recheck = wrapper.findAll('footer button')
      .find((button) => button.text() === 'Check again and continue')!;
    await recheck.trigger('click');
    await flushPromises();
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('detached-backup-cccccccc');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('does not retry an unknown network outcome automatically', async () => {
    /// @case The checkout response is lost after the request was sent.
    /// @expect Explain the unknown outcome and leave retries to an explicit recheck.
    const { wrapper, execute } = openDialog();
    execute.mockRejectedValueOnce(new TypeError('Connection reset'));
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('did not complete');
    expect(execute).toHaveBeenCalledOnce();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('preserves structured checkout errors from HTTP for field-level validation', async () => {
    /// @case The server responds to checkout with a duplicate backup-branch error.
    /// @expect The client preserves the issue so the shared dialog can show an inline error.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: '分支名已存在',
      checkout: { issue: GitCheckoutIssue.branchExists },
    }), { status: 409 })));
    await expect(new GitService().checkoutDetached('C:/fixture', {
      target,
      expected: { head: oldHead },
      backupBranch: suggestion,
    })).rejects.toMatchObject({
      message: '分支名已存在',
      checkout: { issue: GitCheckoutIssue.branchExists },
    });
  });
});

describe('Commit checkout entry and repository refresh', () => {
  it('checks out the right-clicked row rather than the previously selected commit', async () => {
    /// @case Commit A is selected but the user opens commit B's context menu.
    /// @expect The menu emits B as the checkout target.
    const service = new GitService();
    vi.spyOn(service, 'getCommitGraph').mockResolvedValue({ commits });
    const repo = new GitRepoService(service, 'C:/fixture');
    const wrapper = mount(CommitGraph, {
      attachTo: document.body,
      props: { modelValue: [oldHead] },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    await flushPromises();
    await wrapper.findAll('tr')[1].trigger('contextmenu', { clientX: 40, clientY: 60 });
    expect(wrapper.get('[role="menuitem"]').text()).toBe('Check out commit (detached HEAD)');
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('checkout')).toEqual([[target]]);
  });

  it('disables a detached no-op while allowing detachment from a branch', async () => {
    /// @case The current commit is right-clicked, first detached and then attached.
    /// @expect Disable the no-op only for detached HEAD.
    const service = new GitService();
    vi.spyOn(service, 'getCommitGraph').mockResolvedValue({ commits });
    const wrapper = mount(CommitGraph, {
      attachTo: document.body,
      props: { head: oldHead },
      global: {
        provide: { [gitRepoServiceKey as symbol]: new GitRepoService(service, 'C:/fixture') },
      },
    });
    await flushPromises();
    await wrapper.findAll('tr')[0].trigger('contextmenu');
    expect(wrapper.get('[role="menuitem"]').attributes('disabled')).toBeDefined();
    await wrapper.setProps({ branch: 'main' });
    expect(wrapper.get('[role="menuitem"]').attributes('disabled')).toBeUndefined();
  });

  it('refreshes repository state after checkout while keeping the target selected', async () => {
    /// @case A safe checkout completes through the repository's context menu.
    /// @expect Refresh repository state, keep B selected, and disable its no-op checkout.
    const service = new GitService();
    const status = vi.spyOn(service, 'getWorktreeStatus').mockResolvedValue({
      head: oldHead,
      branch: 'main',
      staged: [],
      unstaged: [],
      indexFingerprint: 'before',
    });
    const overview = vi.spyOn(service, 'getRepositoryOverview').mockResolvedValue({
      rootPath: 'C:/fixture',
      worktrees: [],
      branches: [],
      tags: [],
      remotes: [],
      stashes: [],
      submodules: [],
    });
    const history = vi.spyOn(service, 'getCommitGraph').mockResolvedValue({ commits });
    vi.spyOn(service, 'prepareCheckout').mockResolvedValue({
      target,
      current: { head: oldHead, branch: 'main' },
    });
    vi.spyOn(service, 'checkoutDetached').mockImplementation(() => {
      status.mockResolvedValue({
        head: target,
        staged: [],
        unstaged: [],
        indexFingerprint: 'after',
      });
      return Promise.resolve({ head: target });
    });
    const wrapper = mount(GitRepositoryView, {
      attachTo: document.body,
      props: { repo: new GitRepoService(service, 'C:/fixture'), canGoBack: false },
      global: {
        plugins: [createPinia()],
        stubs: { GitRepositorySidebar: true, GitLocalChangesView: true, CommitDetailView: true },
      },
    });
    await flushPromises();
    const before = {
      status: status.mock.calls.length,
      overview: overview.mock.calls.length,
      history: history.mock.calls.length,
    };
    await wrapper.findAll('tr')[1].trigger('contextmenu');
    await wrapper.get('[role="menuitem"]').trigger('click');
    await flushPromises();
    expect(status.mock.calls.length).toBeGreaterThan(before.status);
    expect(overview.mock.calls.length).toBeGreaterThan(before.overview);
    expect(history.mock.calls.length).toBeGreaterThan(before.history);
    expect(wrapper.find('dialog').exists()).toBe(false);
    expect(wrapper.findAll('tr')[1].attributes('aria-selected')).toBe('true');
    await wrapper.findAll('tr')[1].trigger('contextmenu');
    expect(wrapper.get('[role="menuitem"]').attributes('disabled')).toBeDefined();
  });
});
