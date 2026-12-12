// @vitest-environment happy-dom
import { createPinia } from 'pinia';
import { ref, shallowRef } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepositoryOverview } from '@glink/protocol/git';
import { appKey } from '../src/app-context.ts';
import RepositoryPage from '../src/components/git/repository-page.vue';
import WorkspaceRouteView from '../src/components/workspace/workspace-route-view.vue';
import { GitService } from '../src/git/git-service.ts';
import { RecentEntryKind, useRecentEntriesStore } from '../src/ui-state/recent-entries-store.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const overview: RepositoryOverview = {
  rootPath: 'C:/canonical/project',
  worktrees: [],
  branches: [],
  remotes: [],
  tags: [],
  stashes: [],
  submodules: [],
};

async function openWorktree() {
  const pinia = createPinia();
  const recents = useRecentEntriesStore(pinia);
  const git = new GitService();
  let complete!: (value: RepositoryOverview) => void;
  let fail!: (cause: Error) => void;
  const pending = new Promise<RepositoryOverview>((fulfill, reject) => {
    complete = fulfill;
    fail = reject;
  });
  vi.spyOn(git, 'getRepositoryOverview').mockReturnValue(pending);
  vi.spyOn(git, 'getWorktreeStatus').mockResolvedValue({
    staged: [],
    unstaged: [],
    indexFingerprint: 'fixture',
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  });
  await router.push('/');
  const wrapper = mount(RepositoryPage, {
    props: { worktreePath: 'C:/alias/subdirectory' },
    global: {
      plugins: [pinia, router],
      provide: { [appKey as symbol]: { gitService: git, deletionVersion: ref(0) } },
      stubs: {
        SplitPane: { template: '<div><slot name="first" /><slot name="second" /></div>' },
        GitRepositorySidebar: true,
        GitHistoryView: true,
        GitLocalChangesView: true,
      },
    },
  });
  await flushPromises();
  return {
    recents,
    wrapper,
    complete,
    fail,
  };
}

describe('Remembering only successfully opened pages', () => {
  beforeEach(() => localStorage.clear());

  it('records Git’s root once without promoting it again during background refresh', async () => {
    /// @case Open through an alias, finish Git metadata loading, then refresh an already open view.
    /// @expect Record the canonical root only after success; later refreshes preserve MRU order.
    const { recents, complete } = await openWorktree();
    expect(recents.entries).toEqual([]);
    complete(overview);
    await flushPromises();
    expect(recents.entries).toEqual([
      { kind: RecentEntryKind.worktree, path: overview.rootPath, openedAt: expect.any(Number) },
    ]);
    recents.recordWorkspace('another');
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    expect(recents.entries[0]).toEqual({
      kind: RecentEntryKind.workspace,
      id: 'another',
      openedAt: expect.any(Number),
    });
  });

  it('does not remember a worktree whose Git metadata failed to load', async () => {
    /// @case Status succeeds, but repository metadata reports an inaccessible directory.
    /// @expect Keep the failed destination out of recently opened entries.
    const { recents, fail } = await openWorktree();
    fail(new Error('Directory is unavailable.'));
    await flushPromises();
    expect(recents.entries).toEqual([]);
  });

  it('ignores a late response after the user leaves a worktree', async () => {
    /// @case Leave the page while its metadata request is still pending.
    /// @expect An eventual successful response cannot create a visit after the page was closed.
    const { recents, wrapper, complete } = await openWorktree();
    wrapper.unmount();
    complete(overview);
    await flushPromises();
    expect(recents.entries).toEqual([]);
  });

  it('records a workspace only after its document is read', async () => {
    /// @case The catalog contains a workspace, but reading its document is still pending.
    /// @expect Merely requesting the route creates no entry; successful reading stores its ID.
    const pinia = createPinia();
    const recents = useRecentEntriesStore(pinia);
    let complete!: (document: { id: string }) => void;
    const pending = new Promise<{ id: string }>((fulfill) => {
      complete = fulfill;
    });
    const wrapper = mount(WorkspaceRouteView, {
      props: { name: 'Workspace' },
      global: {
        plugins: [pinia],
        provide: { [appKey as symbol]: {
          catalog: shallowRef({ workspaces: [{ id: 'alpha', name: 'Workspace' }] }),
          refreshCatalog: vi.fn().mockResolvedValue(undefined),
          workspaceService: { get: vi.fn().mockReturnValue(pending) },
        } },
        stubs: { WorkspacePage: true, RouterLink: true },
      },
    });
    await flushPromises();
    expect(recents.entries).toEqual([]);
    complete({ id: 'alpha' });
    await flushPromises();
    expect(wrapper.findComponent({ name: 'WorkspacePage' }).exists()).toBe(true);
    expect(recents.entries).toEqual([{
      kind: RecentEntryKind.workspace,
      id: 'alpha',
      openedAt: expect.any(Number),
    }]);
  });
});
