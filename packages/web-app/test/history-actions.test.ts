// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
import {
  GitReplayOperation,
  GitResetMode,
  PreflightState,
  GitCheckoutIssue,
  type GitCommit,
  type GitReplayPlan,
  type GitReplayResult,
  type RepositoryOverview,
} from '@glink/protocol/git';
import CommitGraph from '../src/components/git/commit-graph.vue';
import BranchCreateDialog from '../src/components/git/branch-create-dialog.vue';
import CommitReplayDialog from '../src/components/git/commit-replay-dialog.vue';
import CommitResetDialog from '../src/components/git/commit-reset-dialog.vue';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';
import GitHistoryView from '../src/components/git/git-history-view.vue';
import GitLocalChangesView from '../src/components/git/git-local-changes-view.vue';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';
import { GitView } from '../src/components/git/git-navigation.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';
import { GitCheckoutError } from '../src/git/git-checkout-error.ts';
import { appKey } from '../src/app-context.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const root = 'a'.repeat(40);
const first = 'b'.repeat(40);
const second = 'c'.repeat(40);
const commits: GitCommit[] = [
  {
    sha: second,
    parents: [first],
    subject: 'Second',
    author: 'Test',
    authoredAt: '',
  },
  {
    sha: first,
    parents: [root],
    subject: 'First',
    author: 'Test',
    authoredAt: '',
  },
  {
    sha: root,
    parents: [],
    subject: 'Root',
    author: 'Test',
    authoredAt: '',
  },
];

async function graph(branches: string[] = ['feature/topic']) {
  const repo = new GitRepoService(new GitService(), 'C:/fixture');
  vi.spyOn(repo, 'getCommitGraph').mockResolvedValue({ commits });
  const wrapper = mount(CommitGraph, {
    attachTo: document.body,
    props: {
      head: root,
      branch: 'main',
      references: branches.map((name) => ({
        name,
        ref: `refs/heads/${name}`,
        sha: second,
        current: false,
      })),
    },
    global: { provide: { [gitRepoServiceKey as symbol]: repo } },
  });
  await flushPromises();
  return wrapper;
}

function sidebar() {
  const overview: RepositoryOverview = {
    rootPath: 'C:/fixture',
    branches: [{ name: 'feature/topic', sha: second, current: false }],
    worktrees: [],
    remotes: [],
    tags: [],
    stashes: [],
    submodules: [],
  };
  return mount(GitRepositorySidebar, {
    attachTo: document.body,
    props: {
      modelValue: GitView.history,
      repoPath: overview.rootPath,
      overview,
      changeCount: 0,
      busy: false,
      canGoBack: false,
    },
    global: {
      plugins: [createPinia()],
      provide: { [appKey as symbol]: {} },
    },
  });
}

function replayDialog(operation = GitReplayOperation.cherryPick, selected = commits.slice(0, 2)) {
  const repo = new GitRepoService(new GitService(), 'C:/fixture');
  const plan: GitReplayPlan = {
    current: { head: root, branch: 'main' },
    fingerprint: 'reviewed',
    steps: selected.map((commit) => ({
      sha: commit.sha,
      subject: commit.subject,
      state: PreflightState.ok,
    })),
    canExecute: true,
  };
  const prepare = vi.spyOn(repo, 'prepareReplay').mockResolvedValue(plan);
  const execute = vi.spyOn(repo, 'replayCommits').mockResolvedValue({
    head: second,
    committed: true,
  });
  const wrapper = mount(CommitReplayDialog, {
    attachTo: document.body,
    props: { operation, commits: selected },
    global: { provide: { [gitRepoServiceKey as symbol]: repo } },
  });
  return {
    wrapper,
    repo,
    plan,
    prepare,
    execute,
  };
}

describe('History action menus and dialogs', () => {
  it('clears stale amend mode after a history operation partially changes HEAD', async () => {
    /// @case A batch operation reports failure after its first commit moved HEAD.
    /// @expect Refresh the actual state without allowing the old amend draft to amend the new HEAD.
    const repo = new GitRepoService(new GitService(), 'C:/fixture');
    const state = {
      head: root,
      branch: 'main',
      staged: [],
      unstaged: [],
      indexFingerprint: 'old',
    };
    const status = vi.spyOn(repo, 'getWorktreeStatus').mockResolvedValue(state);
    vi.spyOn(repo, 'getRepositoryOverview').mockResolvedValue({
      rootPath: repo.repoPath,
      worktrees: [],
      branches: [],
      remotes: [],
      tags: [],
      stashes: [],
      submodules: [],
    });
    const wrapper = mount(GitRepositoryView, {
      props: { repo, canGoBack: false },
      global: {
        plugins: [createPinia()],
        stubs: {
          GitRepositorySidebar: true,
          GitHistoryView: true,
          GitLocalChangesView: true,
          CommitReplayDialog: true,
        },
      },
    });
    await flushPromises();
    const local = wrapper.getComponent(GitLocalChangesView);
    local.vm.$emit('update:amend', true);
    await flushPromises();
    expect(local.props('amend')).toBe(true);
    wrapper.getComponent(GitHistoryView).vm.$emit('replay', GitReplayOperation.cherryPick, commits);
    await flushPromises();
    status.mockResolvedValue({ ...state, head: first });
    wrapper.getComponent(CommitReplayDialog).vm.$emit('changed');
    await flushPromises();
    expect(local.props('amend')).toBe(false);
  });

  it('uses graph order for batch cherry-pick and the reverse order for revert', async () => {
    /// @case Select two rows and open the menu from one of those selected rows.
    /// @expect Preserve the selection and send parent-first cherry-pick, child-first revert.
    const wrapper = await graph();
    const rows = wrapper.findAll('tr');
    await rows[0].trigger('click');
    await rows[1].trigger('click', { ctrlKey: true });
    await rows[1].trigger('contextmenu');
    expect(wrapper.findAll('tr[aria-selected="true"]')).toHaveLength(2);
    await wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text().startsWith('Cherry-pick'))!.trigger('click');
    const picked = wrapper.emitted('replay')![0];
    expect(picked[0]).toBe(GitReplayOperation.cherryPick);
    expect((picked[1] as GitCommit[]).map((commit) => commit.sha)).toEqual([first, second]);
    await rows[0].trigger('contextmenu');
    await wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text().startsWith('Revert'))!.trigger('click');
    const reverted = wrapper.emitted('replay')![1];
    expect(reverted[0]).toBe(GitReplayOperation.revert);
    expect((reverted[1] as GitCommit[]).map((commit) => commit.sha)).toEqual([second, first]);
  });

  it.each([
    { branches: [] },
    { branches: ['feature/topic'] },
    { branches: ['feature/topic', 'other'] },
  ])(
    'double-clicks a commit with local branches $branches', async ({ branches }) => {
      /// @case A commit has zero, one, or two local branches.
      /// @expect Only an unambiguous single local branch can be checked out by double-click.
      const wrapper = await graph(branches);
      await wrapper.findAll('tr')[0].trigger('dblclick');
      expect(wrapper.emitted('checkoutBranch'))
        .toEqual(branches.length === 1 ? [['feature/topic']] : undefined);
    },
  );

  it('selects a sidebar branch on click and checks out that branch on double-click', async () => {
    /// @case The user clicks and then double-clicks a nested local branch in the sidebar.
    /// @expect Single click selects the commit; double-click checks out the full branch name.
    const wrapper = sidebar();
    const branch = wrapper.get('[title="feature/topic"]');
    await branch.trigger('click');
    expect(wrapper.emitted('selectCommit')).toEqual([[second]]);
    expect(wrapper.emitted('checkoutBranch')).toBeUndefined();
    await branch.trigger('dblclick');
    expect(wrapper.emitted('checkoutBranch')).toEqual([['feature/topic']]);
  });

  it.each([
    {
      state: 'busy',
      busy: true,
      fetching: false,
      current: false,
    },
    {
      state: 'fetching',
      busy: false,
      fetching: true,
      current: false,
    },
    {
      state: 'already checked out',
      busy: false,
      fetching: false,
      current: true,
    },
  ])('does not double-click checkout a sidebar branch while $state', async ({
    busy,
    fetching,
    current,
  }) => {
    /// @case Repository operations are pending, or the branch is already current.
    /// @expect Double-click does not start a duplicate or redundant checkout.
    const wrapper = sidebar();
    await wrapper.setProps({
      busy,
      fetching,
      overview: {
        ...wrapper.props('overview')!,
        branches: [{ name: 'feature/topic', sha: second, current }],
      },
    });
    await wrapper.get('[title="feature/topic"]').trigger('dblclick');
    expect(wrapper.emitted('checkoutBranch')).toBeUndefined();
  });

  it('checks out the double-clicked label when a commit has multiple local branches', async () => {
    /// @case Two local branch labels point to the same commit.
    /// @expect Each label checks out its own branch exactly once, without the row's ambiguity rule.
    const wrapper = await graph(['feature/topic', 'other']);
    for (const name of ['feature/topic', 'other']) {
      const label = wrapper.findAll('.reference').find((entry) => entry.text() === name)!;
      await label.trigger('dblclick');
    }
    expect(wrapper.emitted('checkoutBranch')).toEqual([['feature/topic'], ['other']]);
  });

  it('does not treat remote and tag labels as local branch checkout gestures', async () => {
    /// @case A commit has one local branch plus remote-tracking and tag labels.
    /// @expect Nonlocal labels do not fall through to the row's local branch.
    const wrapper = await graph();
    await wrapper.setProps({
      references: [
        ...wrapper.props('references')!,
        {
          name: 'origin/topic',
          ref: 'refs/remotes/origin/topic',
          sha: second,
          current: false,
        },
        {
          name: 'release',
          ref: 'refs/tags/release',
          sha: second,
          current: false,
        },
      ],
    });
    for (const name of ['origin/topic', 'release']) {
      const label = wrapper.findAll('.reference').find((entry) => entry.text() === name)!;
      await label.trigger('dblclick');
    }
    expect(wrapper.emitted('checkoutBranch')).toBeUndefined();
  });

  it('ignores modified clicks, disabled checkout, and the current graph branch', async () => {
    /// @case A branch label is double-clicked during selection, while disabled, or already current.
    /// @expect These gestures do not start a checkout.
    const wrapper = await graph();
    const label = wrapper.get('.reference');
    for (const modifier of [
      'ctrlKey',
      'metaKey',
      'shiftKey',
      'altKey',
    ]) {
      await label.trigger('dblclick', { [modifier]: true });
    }
    await wrapper.setProps({ checkoutDisabled: true });
    await label.trigger('dblclick');
    await wrapper.setProps({ checkoutDisabled: false, branch: 'feature/topic' });
    await label.trigger('dblclick');
    expect(wrapper.emitted('checkoutBranch')).toBeUndefined();
  });

  it('does not check out a branch when a pull-request link is double-clicked', async () => {
    /// @case A commit has one local branch and its subject contains a clickable PR link.
    /// @expect The link gesture never bubbles into the commit's branch-checkout gesture.
    const repo = new GitRepoService(new GitService(), 'C:/fixture');
    vi.spyOn(repo, 'getCommitGraph').mockResolvedValue({
      commits: [{ ...commits[0], subject: 'Feature (#7)' }],
    });
    vi.spyOn(repo, 'getPullRequestLinks').mockResolvedValue({
      links: { 7: 'https://example.invalid/pr/7' },
    });
    const wrapper = mount(CommitGraph, {
      attachTo: document.body,
      props: { references: [{
        ref: 'refs/heads/topic',
        name: 'topic',
        sha: second,
        current: false,
      }] },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    await flushPromises();
    await wrapper.get('a').trigger('dblclick');
    expect(wrapper.emitted('checkoutBranch')).toBeUndefined();
  });

  it('creates a branch without switching unless the user selects checkout', async () => {
    /// @case The create-branch dialog opens on a selected commit and checkout stays unchecked.
    /// @expect Creating sends that commit and branch name without changing HEAD implicitly.
    const repo = new GitRepoService(new GitService(), 'C:/fixture');
    const create = vi.spyOn(repo, 'createBranch').mockResolvedValue({ name: 'new/topic' });
    const wrapper = mount(BranchCreateDialog, {
      attachTo: document.body,
      props: { target: first },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    expect(wrapper.get<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(false);
    await wrapper.get('input:not([type])').setValue('new/topic');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(create).toHaveBeenCalledExactlyOnceWith({
      name: 'new/topic',
      target: first,
      checkout: false,
      expected: undefined,
      backupBranch: undefined,
    });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('retries creation with fresh checkout state after HEAD changes', async () => {
    /// @case A create-and-checkout attempt fails because another client changed HEAD.
    /// @expect The next Create click checks fresh state without a separate recheck action.
    const repo = new GitRepoService(new GitService(), 'C:/fixture');
    const prepare = vi.spyOn(repo, 'prepareCheckout').mockResolvedValue({
      target: first,
      current: { head: root, branch: 'main' },
    });
    const create = vi.spyOn(repo, 'createBranch').mockRejectedValueOnce(new GitCheckoutError(
      'HEAD changed', { issue: GitCheckoutIssue.stateChanged },
    )).mockResolvedValue({ name: 'new', checkout: { head: first } });
    const wrapper = mount(BranchCreateDialog, {
      attachTo: document.body,
      props: { target: first },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    await wrapper.get('input:not([type])').setValue('new');
    await wrapper.get('input[type="checkbox"]').setValue(true);
    await flushPromises();
    expect(prepare).not.toHaveBeenCalled();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    prepare.mockResolvedValueOnce({ target: first, current: { head: second } });
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].expected).toEqual({ head: second });
  });

  it('previews direct commit by default and rechecks when leaving changes unstaged', async () => {
    /// @case The user disables the default direct-commit checkbox.
    /// @expect Invalidate the prior plan, recheck no-commit semantics, and require confirmation.
    const {
      wrapper,
      prepare,
      execute,
      plan,
    } = replayDialog();
    expect(execute).not.toHaveBeenCalled();
    await flushPromises();
    expect(prepare.mock.calls[0][0].commit).toBe(true);
    expect(wrapper.text()).toContain('No conflicts detected');
    const next = Promise.withResolvers<GitReplayPlan>();
    prepare.mockReturnValueOnce(next.promise);
    await wrapper.get('input[type="checkbox"]').setValue(false);
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    await flushPromises();
    expect(prepare.mock.calls[1][0].commit).toBe(false);
    next.resolve(plan);
    await flushPromises();
    await wrapper.get('button.primary').trigger('click');
    await flushPromises();
    expect(execute.mock.calls[0][0]).toMatchObject({
      commit: false,
      fingerprint: 'reviewed',
      expected: { head: root, branch: 'main' },
    });
  });

  it('shows conflicts and blocks execution even for programmatic clicks', async () => {
    /// @case Git's preview reports a conflicting file.
    /// @expect Show the conflict in the selected commit row and send no write.
    const {
      wrapper,
      prepare,
      execute,
      plan,
    } = replayDialog();
    prepare.mockResolvedValueOnce({
      ...plan,
      canExecute: false,
      steps: [{
        sha: second,
        subject: 'Second',
        state: PreflightState.error,
        conflicts: ['src/file.ts'],
        error: 'Conflict',
      }],
    });
    await flushPromises();
    await wrapper.findAll('footer button')
      .find((button) => button.text() === 'Check again')!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('src/file.ts');
    await wrapper.get('button.primary').trigger('click');
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps partial progress and blocks duplicate or cancel while running', async () => {
    /// @case The first commit succeeds but a later Git command fails.
    /// @expect Disable repeat actions; retain completed progress and the failure diagnostic.
    const { wrapper, execute } = replayDialog();
    const pending = Promise.withResolvers<GitReplayResult>();
    execute.mockReturnValueOnce(pending.promise);
    await flushPromises();
    await wrapper.get('button.primary').trigger('click');
    execute.mock.calls[0][1]({ sha: second, completed: true });
    execute.mock.calls[0][1]({ sha: first, completed: false });
    await flushPromises();
    expect(wrapper.text()).toContain('1 / 2 completed');
    const cancel = new Event('cancel', { cancelable: true });
    wrapper.get('dialog').element.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await wrapper.get('button.primary').trigger('click');
    expect(execute).toHaveBeenCalledTimes(1);
    pending.reject(new Error('Git hook rejected the second commit'));
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('Git hook rejected');
    expect(wrapper.text()).toContain('1 / 2 completed');
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('lets the user select the merge mainline and includes it in preview', async () => {
    /// @case The selected merge has two parents and the user chooses the second.
    /// @expect Preview receives an explicit mainline and never guesses a merge parent at execution.
    const { wrapper, prepare } = replayDialog(GitReplayOperation.revert, [
      { ...commits[0], parents: [first, root] },
    ]);
    await flushPromises();
    expect(prepare.mock.calls[0][0].commits[0].mainline).toBe(1);
    await wrapper.get('select').setValue('2');
    await flushPromises();
    expect(prepare.mock.calls[1][0].commits[0].mainline).toBe(2);
  });

  it('defaults reset to mixed and requires confirmation for the chosen mode', async () => {
    /// @case Reset opens on main, then the user changes mixed to hard and confirms.
    /// @expect Explain the destructive mode and send the reviewed HEAD state with the reset.
    const repo = new GitRepoService(new GitService(), 'C:/fixture');
    vi.spyOn(repo, 'prepareReset').mockResolvedValue({
      current: { head: second, branch: 'main' },
      fingerprint: 'reviewed',
      staged: 1,
      unstaged: 1,
    });
    const reset = vi.spyOn(repo, 'resetHead').mockResolvedValue({ head: root });
    const wrapper = mount(CommitResetDialog, {
      attachTo: document.body,
      props: { target: root, branch: 'main' },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    await flushPromises();
    expect(wrapper.get<HTMLSelectElement>('select').element.value).toBe(GitResetMode.mixed);
    expect(reset).not.toHaveBeenCalled();
    await wrapper.get('select').setValue(GitResetMode.hard);
    expect(wrapper.text()).toContain('Untracked files or directories blocking checkout');
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(reset).toHaveBeenCalledExactlyOnceWith({
      target: root,
      mode: GitResetMode.hard,
      expected: { head: second, branch: 'main' },
      fingerprint: 'reviewed',
    });
  });
});
