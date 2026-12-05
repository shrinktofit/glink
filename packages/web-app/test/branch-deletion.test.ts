// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  branchDeletionChecks,
  BranchDeletionCheck,
  PreflightState,
  CommitMergeStatus,
  type BranchDeletionPlan,
} from '@glink/protocol/git';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { appKey } from '../src/app-context.ts';
import { GitView } from '../src/components/git/git-navigation.ts';
import BranchDeleteDialog from '../src/components/git/branch-delete-dialog.vue';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const safePlan: BranchDeletionPlan = {
  branch: 'feature/topic',
  commit: 'a'.repeat(40),
  retainingRefs: ['refs/heads/main'],
  token: 'confirmation',
  checks: branchDeletionChecks.map(({ id }) => ({ id, state: PreflightState.ok })),
};

function openDialog() {
  const service = new GitService();
  vi.spyOn(service, 'checkBranchMerge').mockResolvedValue({
    status: CommitMergeStatus.unconfirmed,
    head: safePlan.commit,
    total: 1,
    uncovered: 1,
    pullRequests: [],
  });
  const prepare = vi.spyOn(service, 'planBranchDeletion').mockResolvedValue(safePlan);
  const remove = vi.spyOn(service, 'deleteBranch').mockResolvedValue({
    branch: safePlan.branch,
    commit: safePlan.commit,
  });
  const wrapper = mount(BranchDeleteDialog, {
    attachTo: document.body,
    props: { branch: safePlan.branch },
    global: {
      provide: { [gitRepoServiceKey as symbol]: new GitRepoService(service, 'C:/fixture') },
      stubs: { 'v-progress-circular': true },
    },
  });
  return { wrapper, prepare, remove };
}

describe('Branch deletion confirmation and repository context menu', () => {
  it('waits for preflight and requires explicit confirmation before sending a write', async () => {
    /// @case The user opens deletion, then waits for a safe preflight and confirms.
    /// @expect Deletion requires confirmation, sends one token, and reports completion.
    const { wrapper, remove } = openDialog();
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
    expect(remove).not.toHaveBeenCalled();
    await flushPromises();
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(false);
    expect(wrapper.get('h2').text()).toBe('Delete local branch “feature/topic”');
    expect(wrapper.text()).not.toContain('C:/fixture');
    expect(wrapper.text()).not.toContain(safePlan.commit);
    expect(wrapper.text()).not.toContain('检查 Git 安全删除条件');
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(remove).toHaveBeenCalledExactlyOnceWith('confirmation');
    expect(wrapper.emitted('deleted')).toHaveLength(1);
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('cancels a running preflight without deleting anything', async () => {
    /// @case Preflight is still pending when the user cancels the dialog.
    /// @expect Closing aborts the read and never sends a deletion request.
    const { wrapper, prepare, remove } = openDialog();
    const signal = prepare.mock.calls[0][3];
    await wrapper.get('footer button').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    expect(remove).not.toHaveBeenCalled();
  });

  it('allows explicit confirmation of a retention warning', async () => {
    /// @case Git found no other retaining refs, and preflight issued a warning confirmation token.
    /// @expect Show the warning and permit deletion only after the user explicitly confirms.
    const { wrapper, prepare, remove } = openDialog();
    await flushPromises();
    prepare.mockResolvedValueOnce({
      ...safePlan,
      retainingRefs: [],
      checks: safePlan.checks.map((check) => check.id === BranchDeletionCheck.commits
        ? { ...check, state: PreflightState.warn, detail: '删除后可能丢失提交历史。' }
        : check),
    });
    await wrapper.get('footer button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(wrapper.get('.commit-merge-check.warning').text()).toContain('has not been confirmed');
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(remove).toHaveBeenCalledExactlyOnceWith('confirmation');
  });

  it('still blocks errors alongside a retention warning', async () => {
    /// @case A warning exists, but the branch is also occupied by a worktree.
    /// @expect Even with a token present, the error keeps confirmation disabled.
    const { wrapper, prepare, remove } = openDialog();
    await flushPromises();
    prepare.mockResolvedValueOnce({
      ...safePlan,
      retainingRefs: [],
      checks: safePlan.checks.map((check) => ({
        ...check,
        state: check.id === BranchDeletionCheck.commits
          ? PreflightState.warn
          : check.id === BranchDeletionCheck.worktrees ? PreflightState.error : PreflightState.ok,
      })),
    });
    await wrapper.get('footer button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
    await wrapper.get('button.destructive').trigger('click');
    expect(remove).not.toHaveBeenCalled();
  });

  it('disables deletion and shows the affected workspace and project', async () => {
    /// @case Preflight discovers a workspace baseline referencing the branch.
    /// @expect The reason is visible and even a programmatic click cannot send deletion.
    const { wrapper, prepare, remove } = openDialog();
    prepare.mockResolvedValueOnce({
      ...safePlan,
      token: undefined,
      checks: safePlan.checks.map((check, index) => index === 2
        ? {
          ...check,
          state: PreflightState.error,
          detail: '工作区「Test」 → 项目「Engine」 → 基线',
        }
        : check),
    });
    await flushPromises();
    await wrapper.get('footer button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('工作区「Test」 → 项目「Engine」 → 基线');
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
    await wrapper.get('button.destructive').trigger('click');
    expect(remove).not.toHaveBeenCalled();
  });

  it('locks concurrent interaction and invalidates confirmation after failure', async () => {
    /// @case A slow deletion is clicked twice, then rejected because repository state changed.
    /// @expect One request is sent, cancellation waits for execution, and the token is not reused.
    const { wrapper, prepare, remove } = openDialog();
    let rejectDelete: (error: Error) => void = () => {
      throw new Error('Deletion did not start');
    };
    remove.mockImplementationOnce(() => new Promise((_fulfill, reject) => {
      rejectDelete = reject;
    }));
    await flushPromises();
    await wrapper.get('button.destructive').trigger('click');
    await wrapper.get('button.destructive').trigger('click');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(wrapper.get<HTMLButtonElement>('footer button').element.disabled).toBe(true);
    const cancel = new Event('cancel', { cancelable: true });
    wrapper.element.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    rejectDelete(new Error('分支已变化，请重新检查'));
    await flushPromises();
    expect(wrapper.text()).toContain('分支已变化');
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
    expect(wrapper.emitted('deleted')).toBeUndefined();
    prepare.mockResolvedValueOnce({
      ...safePlan,
      token: 'reconfirmed-warning',
      retainingRefs: [],
      checks: safePlan.checks.map((check) => check.id === BranchDeletionCheck.commits
        ? { ...check, state: PreflightState.warn, detail: '删除后可能丢失提交历史。' }
        : check),
    });
    await wrapper.get('footer button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(false);
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(remove).toHaveBeenNthCalledWith(2, 'reconfirmed-warning');
  });

  it('marks interrupted preflight as failed and stops its spinner', async () => {
    /// @case The progress stream disconnects while its first check is running.
    /// @expect The row shows failure, confirmation stays disabled, and retry remains available.
    const { wrapper, prepare, remove } = openDialog();
    await flushPromises();
    prepare.mockImplementationOnce((_path, _branch, report) => {
      report({ id: branchDeletionChecks[0].id, state: PreflightState.inProgress });
      return Promise.reject(new Error('预检连接提前结束'));
    });
    await wrapper.get('footer button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(wrapper.get('.preflight-checks > .error').text()).toContain('预检连接提前结束');
    expect(wrapper.find('.preflight-checks > .in-progress').exists()).toBe(false);
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
    expect(remove).not.toHaveBeenCalled();
  });

  it('offers deletion only on local branch leaves', async () => {
    /// @case The user right-clicks a local branch, its grouping folder, and a remote branch.
    /// @expect Only a local leaf opens the delete action; folders and remote refs do not.
    const wrapper = mount(GitRepositorySidebar, {
      props: {
        modelValue: GitView.history,
        repoPath: 'C:/fixture',
        changeCount: 0,
        busy: false,
        canGoBack: false,
        overview: {
          rootPath: 'C:/fixture',
          worktrees: [],
          tags: [],
          stashes: [],
          submodules: [],
          branches: [{ name: 'feature/topic', sha: safePlan.commit, current: false }],
          remotes: [{ name: 'origin',
            fetchUrl: 'unused',
            branches: [
              { name: 'origin/main', sha: safePlan.commit, current: false },
            ] }],
        },
      },
      global: {
        plugins: [createPinia()],
        provide: { [appKey as symbol]: {} },
      },
    });
    await wrapper.get('[aria-label="Branches"] [title="feature"]').trigger('contextmenu');
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    await wrapper.get('[aria-label="origin branches"] [title="main"]').trigger('contextmenu');
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    await wrapper.get('[title="feature/topic"]').trigger('contextmenu');
    const remove = wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Delete branch…')!;
    expect(remove).toBeDefined();
    await remove.trigger('click');
    expect(wrapper.emitted('deleteBranch')).toEqual([['feature/topic']]);
  });
});
