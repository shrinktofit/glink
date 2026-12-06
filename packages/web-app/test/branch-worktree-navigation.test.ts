// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitWorktree } from '@glink/protocol/git';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';
import CommitGraph from '../src/components/git/commit-graph.vue';
import { GitView } from '../src/components/git/git-navigation.ts';
import { appKey } from '../src/app-context.ts';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const sha = 'a'.repeat(40);
const worktrees: GitWorktree[] = ['C:/main', 'C:/linked'].map((path, index) => ({
  path,
  head: sha,
  branch: 'feature/topic',
  current: index === 0,
  detached: false,
  bare: false,
  locked: false,
  prunable: false,
}));

async function openSidebar(entries = worktrees) {
  const wrapper = mount(GitRepositorySidebar, {
    props: {
      modelValue: GitView.history,
      repoPath: 'C:/main',
      changeCount: 0,
      busy: false,
      canGoBack: false,
      overview: {
        rootPath: 'C:/main',
        worktrees: entries,
        branches: [{ name: 'feature/topic', sha, current: false }],
        tags: [],
        remotes: [],
        stashes: [],
        submodules: [],
      },
    },
    global: {
      plugins: [createPinia()],
      provide: { [appKey as symbol]: {} },
    },
  });
  await wrapper.get('[title="feature/topic"]').trigger('contextmenu');
  return wrapper;
}

describe('Opening a worktree that has a branch checked out', () => {
  it('opens the first matching worktree without deleting the branch', async () => {
    /// @case The same branch is checked out in two worktrees in Git list order.
    /// @expect Open the first one and dismiss the menu without emitting a deletion request.
    const wrapper = await openSidebar();
    const open = wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Open checked-out worktree')!;
    expect(open).toBeDefined();
    await open.trigger('click');
    expect(wrapper.emitted('openRepository')).toEqual([['C:/main']]);
    expect(wrapper.emitted('deleteBranch')).toBeUndefined();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
  });

  it('hides opening an unchecked-out branch while keeping deletion available', async () => {
    /// @case No worktree has this branch checked out.
    /// @expect There is no open action, while deletion remains available.
    const wrapper = await openSidebar([]);
    const items = wrapper.findAll('[role="menuitem"]');
    const open = items.find((item) => item.text() === 'Open checked-out worktree')!;
    expect(open).toBeUndefined();
    expect(wrapper.emitted('openRepository')).toBeUndefined();
    const remove = items.find((item) => item.text() === 'Delete branch…')!;
    expect(remove.attributes('disabled')).toBeUndefined();
  });

  it('skips missing worktrees and still opens a locked but accessible worktree', async () => {
    /// @case The first match is prunable; the second is locked against deletion.
    /// @expect Open the second, because a deletion lock does not prevent browsing.
    const wrapper = await openSidebar([
      { ...worktrees[0], prunable: true },
      { ...worktrees[1], locked: true },
    ]);
    await wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Open checked-out worktree')!.trigger('click');
    expect(wrapper.emitted('openRepository')).toEqual([['C:/linked']]);
  });

  it('opens the worktree for the branch chosen in a commit submenu', async () => {
    /// @case A branch and a same-named tag share the commit being right-clicked.
    /// @expect The branch submenu opens its actual worktree, without using the tag as a branch.
    const service = new GitService();
    vi.spyOn(service, 'getCommitGraph').mockResolvedValue({ commits: [{
      sha,
      parents: [],
      subject: 'Commit',
      author: 'Test',
      authoredAt: '2026-11-28T00:00:00Z',
    }] });
    const wrapper = mount(CommitGraph, {
      attachTo: document.body,
      props: {
        worktrees,
        references: [
          {
            ref: 'refs/heads/feature/topic',
            name: 'feature/topic',
            sha,
            current: false,
          },
          {
            ref: 'refs/tags/feature/topic',
            name: 'feature/topic',
            sha,
            current: false,
          },
        ],
      },
      global: {
        plugins: [createPinia()],
        provide: { [gitRepoServiceKey as symbol]: new GitRepoService(service, 'C:/main') },
      },
    });
    await flushPromises();
    await wrapper.get('tr').trigger('contextmenu');
    await flushPromises();
    await wrapper.get('button[aria-haspopup="menu"]').trigger('click');
    await flushPromises();
    await wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Open checked-out worktree')!.trigger('click');
    expect(wrapper.emitted('openWorktree')).toEqual([['C:/main']]);
    expect(wrapper.emitted('deleteBranch')).toBeUndefined();
  });
});
