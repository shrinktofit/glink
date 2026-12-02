// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GitPushUpdateKind,
  type GitPushOptions,
  type GitPushResult,
  type RepositoryOverview,
} from '@glink/protocol/git';
import BranchPushDialog from '../src/components/git/branch-push-dialog.vue';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';
import GitHistoryView from '../src/components/git/git-history-view.vue';
import CommitGraph from '../src/components/git/commit-graph.vue';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { appKey } from '../src/app-context.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const branch = 'feature/topic';
const sha = 'a'.repeat(40);
const settings: GitPushOptions = {
  remotes: [{ name: 'origin', pushUrls: ['https://example.invalid/repo.git'] }],
  defaultRemote: 'origin',
  defaultBranch: 'review/topic',
};
const safePlan: GitPushResult = {
  commit: sha,
  updates: [{ url: settings.remotes[0].pushUrls[0], kind: GitPushUpdateKind.create }],
};
const overview: RepositoryOverview = {
  rootPath: 'C:/fixture',
  branches: [{ name: branch, sha, current: false }],
  worktrees: [],
  tags: [],
  stashes: [],
  submodules: [],
  remotes: [{ name: 'origin', fetchUrl: settings.remotes[0].pushUrls[0], branches: [] }],
};

function openDialog(options = settings) {
  const repo = new GitRepoService(new GitService(), overview.rootPath);
  vi.spyOn(repo, 'getPushOptions').mockResolvedValue(options);
  const preview = vi.spyOn(repo, 'previewPush').mockResolvedValue(safePlan);
  const push = vi.spyOn(repo, 'push').mockResolvedValue(safePlan);
  const wrapper = mount(BranchPushDialog, {
    attachTo: document.body,
    props: { branch, remotes: overview.remotes },
    global: { provide: { [gitRepoServiceKey as symbol]: repo } },
  });
  return {
    wrapper,
    repo,
    preview,
    push,
  };
}

describe('Branch push dialog and branch menu integration', () => {
  it('previews the explicit target before enabling a confirmed push', async () => {
    /// @case A new branch has a unique default remote and a selected destination.
    /// @expect Opening is read-only; confirmation pushes the reviewed commit and upstream choice.
    const { wrapper, preview, push } = openDialog();
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    expect(push).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
    });
    expect(wrapper.get('h2').text()).toContain(branch);
    expect(wrapper.get<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(true);
    expect(preview).toHaveBeenLastCalledWith({
      branch,
      remote: 'origin',
      remoteBranch: 'review/topic',
    }, expect.any(AbortSignal));
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(push).toHaveBeenCalledExactlyOnceWith({
      branch,
      remote: 'origin',
      remoteBranch: 'review/topic',
      expectedCommit: sha,
      setUpstream: true,
    }, expect.any(Function));
    expect(wrapper.text()).toContain('Remote branch created');
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('keeps the upstream and waits for an ambiguous remote to be chosen', async () => {
    /// @case A branch tracks upstream/main and Git cannot choose one of two push remotes.
    /// @expect Preserve the upstream by default and do not preview or push before the user chooses.
    const { wrapper, preview, push } = openDialog({
      ...settings,
      remotes: [...settings.remotes, { name: 'fork', pushUrls: ['https://example.invalid/fork.git'] }],
      defaultRemote: undefined,
      upstream: { remote: 'upstream', branch: 'main' },
    });
    await flushPromises();
    expect(wrapper.get<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(false);
    expect(wrapper.text()).toContain('upstream/main');
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    expect(preview).not.toHaveBeenCalled();
    await wrapper.get('select').setValue('fork');
    await vi.waitFor(() => expect(preview).toHaveBeenCalled());
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(push.mock.calls[0][0]).toMatchObject({ remote: 'fork', setUpstream: false });
  });

  it('invalidates old previews and ignores late responses for previous targets', async () => {
    /// @case A preview is pending when the target branch changes.
    /// @expect Cancel the previous request and only enable confirmation for the new target.
    const { wrapper, preview, push } = openDialog();
    let finish!: (plan: GitPushResult) => void;
    preview.mockReturnValueOnce(new Promise((fulfill) => {
      finish = fulfill;
    }));
    await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    const oldSignal = preview.mock.calls[0][1]!;
    await wrapper.get('input:not([type])').setValue('new-target');
    expect(oldSignal.aborted).toBe(true);
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    finish(safePlan);
    await flushPromises();
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    await vi.waitFor(() => {
      expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
    });
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(push.mock.calls[0][0].remoteBranch).toBe('new-target');
  });

  it('shows Git rejection and requires a fresh check after a failed push', async () => {
    /// @case The remote changes or rejects the push after a successful dry-run.
    /// @expect Keep the error visible, refresh refs, and never retry a write automatically.
    const { wrapper, push, preview } = openDialog();
    push.mockRejectedValueOnce(new Error('remote rejected: protected branch'));
    await vi.waitFor(() => {
      expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
    });
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('protected branch');
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(wrapper.emitted('close')).toBeUndefined();
    preview.mockRejectedValueOnce(new Error('non-fast-forward'));
    await wrapper.findAll('footer button')
      .find((button) => button.text() === 'Check again')!.trigger('click');
    await vi.waitFor(() => {
      expect(wrapper.get('[role="alert"]').text()).toContain('non-fast-forward');
    });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('disables repeat submits and closing while showing real Git progress', async () => {
    /// @case The push promise has not settled and Git is reporting transfer progress.
    /// @expect Disable fields and actions; escape and repeat submissions cannot disrupt the write.
    const { wrapper, push } = openDialog();
    let finish!: (result: GitPushResult) => void;
    push.mockReturnValueOnce(new Promise((fulfill) => {
      finish = fulfill;
    }));
    await vi.waitFor(() => {
      expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
    });
    await wrapper.get('form').trigger('submit');
    push.mock.calls[0][1]('Writing objects: 50%\rWriting objects: 100%\n');
    await flushPromises();
    expect(wrapper.text()).toContain('Writing objects: 100%');
    expect(wrapper.get<HTMLFieldSetElement>('fieldset').element.disabled).toBe(true);
    expect(wrapper.findAll('footer button')
      .every((button) => (button.element as HTMLButtonElement).disabled)).toBe(true);
    const cancel = new Event('cancel', { cancelable: true });
    wrapper.get('dialog').element.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await wrapper.get('form').trigger('submit');
    expect(push).toHaveBeenCalledTimes(1);
    finish(safePlan);
    await flushPromises();
    expect(wrapper.emitted('changed')).toHaveLength(1);
  });

  it('cancels preview reads on close without sending a push', async () => {
    /// @case The user closes the dialog while a target preview is pending.
    /// @expect Unmount aborts the read; no write is sent.
    const { wrapper, preview, push } = openDialog();
    preview.mockReturnValueOnce(Promise.withResolvers<GitPushResult>().promise);
    await vi.waitFor(() => expect(preview).toHaveBeenCalled());
    const signal = preview.mock.calls[0][1]!;
    await wrapper.get('footer button').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('pushes the selected commit branch submenu rather than the current branch', async () => {
    /// @case A commit has two local branches and a similarly named remote ref.
    /// @expect Push acts on the chosen local branch and dismisses the commit menu.
    const repo = new GitRepoService(new GitService(), overview.rootPath);
    vi.spyOn(repo, 'getCommitGraph').mockResolvedValue({ commits: [{
      sha,
      parents: [],
      subject: 'Commit',
      author: 'Test',
      authoredAt: '2026-12-02T00:00:00Z',
    }] });
    const wrapper = mount(CommitGraph, {
      attachTo: document.body,
      props: {
        references: ['refs/heads/main', `refs/heads/${branch}`, `refs/remotes/origin/${branch}`]
          .map((ref) => ({
            ref,
            name: ref,
            sha,
            current: false,
          })),
      },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    await flushPromises();
    await wrapper.get('tr').trigger('contextmenu');
    await flushPromises();
    await wrapper.get(`button[aria-label="Branch ${branch}"]`).trigger('click');
    await flushPromises();
    await wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Push branch…')!.trigger('click');
    expect(wrapper.emitted('pushBranch')).toEqual([[branch]]);
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
  });

  it('refreshes references without changing the current view or selection', async () => {
    /// @case A sidebar push finishes while a historical commit is selected.
    /// @expect Open the dialog and refresh metadata, retaining the worktree and commit selection.
    const repo = new GitRepoService(new GitService(), overview.rootPath);
    const readOverview = vi.spyOn(repo, 'getRepositoryOverview').mockResolvedValue(overview);
    const readStatus = vi.spyOn(repo, 'getWorktreeStatus').mockResolvedValue({
      staged: [],
      unstaged: [],
      indexFingerprint: 'index',
    });
    const wrapper = mount(GitRepositoryView, {
      props: { repo, canGoBack: false },
      global: {
        plugins: [createPinia()],
        provide: { [appKey as symbol]: {} },
        stubs: { GitHistoryView: true, GitLocalChangesView: true, BranchPushDialog: true },
      },
    });
    await flushPromises();
    const history = wrapper.getComponent(GitHistoryView);
    const sidebar = wrapper.getComponent(GitRepositorySidebar);
    history.vm.$emit('update:modelValue', [sha]);
    await flushPromises();
    await sidebar.get(`[title="${branch}"]`).trigger('contextmenu');
    await sidebar.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Push branch…')!.trigger('click');
    await flushPromises();
    const dialog = wrapper.getComponent(BranchPushDialog);
    expect(dialog.props('branch')).toBe(branch);
    dialog.vm.$emit('changed');
    await flushPromises();
    expect(readOverview).toHaveBeenCalledTimes(2);
    expect(readStatus).toHaveBeenCalledTimes(1);
    expect(wrapper.getComponent(GitHistoryView).props('modelValue')).toEqual([sha]);
  });
});
