// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { VBtn } from 'vuetify/components/VBtn';
import { VTooltip } from 'vuetify/components/VTooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitDiffType, type RepositoryOverview, type WorktreeStatus } from '@glink/protocol/git';
import { appKey } from '../src/app-context.ts';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';
import { GitRepoService } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

async function openRepository() {
  const repo = new GitRepoService(new GitService(), 'C:/temporary/repo');
  const state: WorktreeStatus = {
    head: 'a'.repeat(40),
    branch: 'main',
    headMessage: 'Previous commit',
    indexFingerprint: 'index',
    staged: [{ path: 'staged.txt', type: GitDiffType.modified }],
    unstaged: [{ path: 'loose.txt', type: GitDiffType.modified }],
  };
  const overview: RepositoryOverview = {
    rootPath: repo.repoPath,
    worktrees: [],
    branches: [],
    remotes: [],
    tags: [],
    stashes: [],
    submodules: [],
  };
  const readStatus = vi.spyOn(repo, 'getWorktreeStatus').mockResolvedValue(state);
  vi.spyOn(repo, 'getRepositoryOverview').mockResolvedValue(overview);
  vi.spyOn(repo, 'getFileDiff').mockResolvedValue({ original: 'before', modified: 'after' });
  const wrapper = mount(GitRepositoryView, {
    attachTo: document.body,
    props: { repo, canGoBack: false },
    global: {
      plugins: [createPinia()],
      components: { VBtn, VTooltip },
      provide: { [appKey as symbol]: {} },
      stubs: {
        GitHistoryView: true,
        DiffView: { template: '<div data-reader />' },
        GitCheckoutDialog: true,
        BranchDeleteDialog: true,
      },
    },
  });
  await flushPromises();
  await wrapper.findAll('.views button')[0].trigger('click');
  await wrapper.get('[aria-label="Staged changes"] [role="treeitem"]').trigger('click');
  await flushPromises();
  await wrapper.get('[aria-label="Commit message"]').setValue('Keep this draft');
  return {
    wrapper,
    repo,
    state,
    readStatus,
  };
}

describe('Repository background refresh on focus', () => {
  it('advances past hidden test files after staging', async () => {
    /// @case The next unstaged row is a test file when staging a source file with Hide tests on.
    /// @expect Select the next visible source file and keep staged tests visible.
    const {
      wrapper,
      state,
      readStatus,
      repo,
    } = await openRepository();
    const files = ['src/a.ts', 'src/b.test.ts', 'src/c.ts'].map((path) => ({
      path,
      type: GitDiffType.modified,
    }));
    readStatus.mockResolvedValue({ ...state, unstaged: files });
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    await wrapper.get('[aria-label="Unstaged changes"] header button').trigger('click');
    const stage = vi.spyOn(repo, 'changeIndex').mockResolvedValue({
      ...state,
      staged: [...state.staged, files[0]],
      unstaged: files.slice(1),
      indexFingerprint: 'new-index',
    });
    await wrapper.get('[aria-label="Stage src/a.ts"]').trigger('click');
    await flushPromises();
    expect(stage).toHaveBeenCalledOnce();
    expect(wrapper.get('[aria-label="Unstaged changes"] [title="src/c.ts"]')
      .attributes('aria-selected')).toBe('true');
    expect(wrapper.find('[aria-label="Stage src/b.test.ts"]').exists()).toBe(false);
  });

  it.each([false, true])('keeps content and controls stable; refresh fails: %s', async (fails) => {
    /// @case Repeated focus events arrive while a loaded repository refreshes slowly.
    /// @expect Coalesce the request and keep rows, the reader, draft and valid actions in place.
    const { wrapper, state, readStatus } = await openRepository();
    const reader = wrapper.get('[data-reader]').element;
    const row = wrapper.get('[aria-label="Staged changes"] [role="treeitem"]').element;
    const commit = wrapper.get<HTMLButtonElement>('.commit-form button[type="submit"]');
    const stage = wrapper.get<HTMLButtonElement>('[aria-label="Stage loose.txt"]');
    expect(commit.element.disabled).toBe(false);
    const response = Promise.withResolvers<WorktreeStatus>();
    readStatus.mockReturnValue(response.promise);
    try {
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      expect(readStatus).toHaveBeenCalledTimes(2);
      expect(commit.element.disabled).toBe(false);
      expect(stage.element.disabled).toBe(false);
      expect(wrapper.get('[data-reader]').element).toBe(reader);
      expect(wrapper.get('[aria-label="Staged changes"] [role="treeitem"]').element).toBe(row);
    } finally {
      if (fails) {
        response.reject(new Error('Status unavailable'));
      } else {
        response.resolve(structuredClone(state));
      }
      await flushPromises();
    }
    expect(wrapper.get('[data-reader]').element).toBe(reader);
    expect(wrapper.get<HTMLInputElement>('[aria-label="Commit message"]').element.value)
      .toBe('Keep this draft');
    if (fails) {
      expect(wrapper.get('[role="alert"]').text()).toContain('Status unavailable');
    }
  });

  it('does not let a late refresh overwrite a completed index operation', async () => {
    /// @case The user stages a file while an older status request remains pending.
    /// @expect Apply the stage result; ignore old responses even if cancellation is ignored.
    const {
      wrapper,
      repo,
      state,
      readStatus,
    } = await openRepository();
    const response = Promise.withResolvers<WorktreeStatus>();
    readStatus.mockReturnValueOnce(response.promise);
    vi.spyOn(repo, 'changeIndex').mockResolvedValue({
      ...state,
      staged: [...state.staged, ...state.unstaged],
      unstaged: [],
      indexFingerprint: 'staged-index',
    });
    try {
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      await wrapper.get('[aria-label="Stage loose.txt"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[aria-label="Unstage loose.txt"]').exists()).toBe(true);
    } finally {
      response.resolve(structuredClone(state));
      await flushPromises();
    }
    expect(wrapper.find('[aria-label="Unstage loose.txt"]').exists()).toBe(true);
    expect(wrapper.find('[aria-label="Stage loose.txt"]').exists()).toBe(false);
  });
});
