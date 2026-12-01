// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GitDiffType,
  GitIndexAction,
  type RepositoryOverview,
  type WorktreeModificationStatus,
  type WorktreeStatus,
} from '@glink/protocol/git';
import { appKey } from '../src/app-context.ts';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';
import GitLocalChangesView from '../src/components/git/git-local-changes-view.vue';
import { GitRepoService } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';
import { GitIndexScope } from '../src/git/git-index-target.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

function openRepository(linkedCount = 1) {
  const git = new GitService();
  const repo = new GitRepoService(git, 'C:/temporary/main');
  const state: WorktreeStatus = {
    head: 'a'.repeat(40),
    indexFingerprint: 'index',
    staged: [],
    unstaged: [{ path: 'file.txt', type: GitDiffType.modified }],
  };
  const overview: RepositoryOverview = {
    rootPath: repo.repoPath,
    worktrees: Array.from({ length: linkedCount + 1 }, (_, index) => ({
      path: index === 0 ? repo.repoPath : `C:/temporary/linked-${index}`,
      current: index === 0,
      detached: true,
      bare: false,
      locked: false,
      prunable: false,
    })),
    branches: [],
    remotes: [],
    tags: [],
    stashes: [],
    submodules: [],
  };
  const readStatus = vi.spyOn(repo, 'getWorktreeStatus').mockResolvedValue(state);
  vi.spyOn(repo, 'getRepositoryOverview')
    .mockImplementation(() => Promise.resolve(structuredClone(overview)));
  const readModification = vi.spyOn(git, 'getWorktreeModification');

  function mountView() {
    return mount(GitRepositoryView, {
      props: { repo, canGoBack: false },
      global: {
        plugins: [createPinia()],
        provide: { [appKey as symbol]: {} },
        stubs: {
          GitHistoryView: true,
          GitLocalChangesView: true,
          GitCheckoutDialog: true,
          BranchDeleteDialog: true,
        },
      },
    });
  }

  return {
    repo,
    state,
    overview,
    readStatus,
    readModification,
    mountView,
  };
}

describe('Worktree dirty corner badges in repository navigation', () => {
  it('reads in bounded batches and distinguishes dirty, clean and unknown', async () => {
    /// @case Several worktrees have slow status reads, including one unavailable worktree.
    /// @expect Render immediately, update each result independently, and cancel reads on exit.
    const { overview, readModification, mountView } = openRepository(7);
    overview.worktrees.push(
      { ...overview.worktrees[1], path: 'C:/temporary/bare', bare: true },
      { ...overview.worktrees[1], path: 'C:/temporary/missing', prunable: true },
    );
    const pending = new Map<
      string, ReturnType<typeof Promise.withResolvers<WorktreeModificationStatus>>
    >();
    readModification.mockImplementation((path) => {
      const response = Promise.withResolvers<WorktreeModificationStatus>();
      pending.set(path, response);
      return response.promise;
    });
    const wrapper = mountView();
    await flushPromises();
    expect(wrapper.findAll('.worktree-glyph')).toHaveLength(10);
    expect(readModification).toHaveBeenCalledTimes(4);
    const current = wrapper.get('.nav-entry.current');
    expect(current.get('.worktree-glyph').classes()).toContain('modified');
    expect(current.get('.worktree-glyph').text()).toBe('▱');
    expect(current.get('[aria-label="Current worktree"]').text()).toBe('✓');
    const dirty = wrapper.get('.nav-entry[title="C:/temporary/linked-1"] .worktree-glyph');
    expect(dirty.attributes('aria-label')).toBe('Reading worktree status');
    expect(dirty.classes()).not.toContain('modified');

    pending.get('C:/temporary/linked-1')!.resolve({ modified: true });
    pending.get('C:/temporary/linked-2')!.resolve({ modified: false });
    pending.get('C:/temporary/linked-3')!.reject(new Error('Worktree removed'));
    await flushPromises();
    expect(dirty.classes()).toContain('modified');
    expect(dirty.attributes('aria-label')).toBe('Uncommitted changes');
    expect(wrapper.get('.nav-entry[title="C:/temporary/linked-2"] .worktree-glyph')
      .attributes('aria-label')).toBe('Clean');
    expect(wrapper.get('.nav-entry[title="C:/temporary/linked-3"] .worktree-glyph')
      .attributes('aria-label')).toContain('Worktree status unavailable: Error: Worktree removed');
    expect(readModification).toHaveBeenCalledTimes(7);
    expect([...pending.keys()]).toEqual(overview.worktrees.slice(1, 8).map((entry) => entry.path));

    wrapper.unmount();
    for (const [, signal] of readModification.mock.calls) {
      expect(signal!.aborted).toBe(true);
    }
    for (const response of pending.values()) {
      response.resolve({ modified: false });
    }
    await flushPromises();
    expect(readModification).toHaveBeenCalledTimes(7);
  });

  it('retains badges while refreshing and ignores obsolete responses', async () => {
    /// @case Two refreshes overlap while a worktree previously reported dirty.
    /// @expect Keep the badge until the latest read settles; discard older responses.
    const { readModification, mountView } = openRepository();
    readModification.mockResolvedValue({ modified: true });
    const wrapper = mountView();
    await flushPromises();
    const badge = wrapper.get('.nav-entry[title="C:/temporary/linked-1"] .worktree-glyph');
    const older = Promise.withResolvers<WorktreeModificationStatus>();
    const latest = Promise.withResolvers<WorktreeModificationStatus>();
    readModification.mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise);
    await wrapper.get('[aria-label="Refresh repository"]').trigger('click');
    await flushPromises();
    expect(badge.classes()).toContain('modified');
    await wrapper.get('[aria-label="Refresh repository"]').trigger('click');
    await flushPromises();
    expect(readModification.mock.calls[1][1]!.aborted).toBe(true);
    older.resolve({ modified: false });
    await flushPromises();
    expect(badge.classes()).toContain('modified');
    latest.resolve({ modified: false });
    await flushPromises();
    expect(badge.classes()).not.toContain('modified');
    expect(badge.attributes('aria-label')).toBe('Clean');
  });

  it('reuses index snapshots for the current badge and clears it after committing', async () => {
    /// @case The current worktree is staged and committed while a sibling status read is slow.
    /// @expect Index changes need no extra status query, and the commit refresh clears the badge.
    const {
      repo,
      state,
      overview,
      readStatus,
      readModification,
      mountView,
    } = openRepository();
    overview.rootPath = repo.repoPath.toLowerCase();
    const pending = Promise.withResolvers<WorktreeModificationStatus>();
    readModification.mockReturnValue(pending.promise);
    vi.spyOn(repo, 'changeIndex').mockResolvedValue({
      ...state,
      staged: state.unstaged,
      unstaged: [],
    });
    vi.spyOn(repo, 'commit').mockResolvedValue(undefined);
    const wrapper = mountView();
    await flushPromises();
    const currentBadge = wrapper.get('.nav-entry.current .worktree-glyph');
    const changes = wrapper.getComponent(GitLocalChangesView);
    changes.vm.$emit('changeIndex',
      { scope: GitIndexScope.file, path: 'file.txt' },
      GitIndexAction.stage);
    await flushPromises();
    expect(currentBadge.classes()).toContain('modified');
    expect(readStatus).toHaveBeenCalledTimes(1);
    expect(readModification).toHaveBeenCalledTimes(1);
    readStatus.mockResolvedValue({ ...state, staged: [], unstaged: [] });
    changes.vm.$emit('commit', { message: 'Save work', amend: false });
    await flushPromises();
    expect(currentBadge.classes()).not.toContain('modified');
    expect(readModification.mock.calls.every(([path]) => path !== repo.repoPath)).toBe(true);
    pending.resolve({ modified: true });
    await flushPromises();
    expect(currentBadge.classes()).not.toContain('modified');
  });

  it('drops removed worktrees without allowing their late status to reappear', async () => {
    /// @case A worktree disappears from the refreshed overview before its status returns.
    /// @expect Remove only that row and ignore its late dirty result.
    const { overview, readModification, mountView } = openRepository();
    const response = Promise.withResolvers<WorktreeModificationStatus>();
    readModification.mockReturnValue(response.promise);
    const wrapper = mountView();
    await flushPromises();
    const current = wrapper.get('.nav-entry.current').element;
    overview.worktrees.splice(1);
    await wrapper.get('[aria-label="Refresh repository"]').trigger('click');
    await flushPromises();
    response.resolve({ modified: true });
    await flushPromises();
    expect(wrapper.findAll('.worktree-glyph')).toHaveLength(1);
    expect(wrapper.get('.nav-entry.current').element).toBe(current);
    expect(readModification.mock.calls[0][1]!.aborted).toBe(true);
  });
});
