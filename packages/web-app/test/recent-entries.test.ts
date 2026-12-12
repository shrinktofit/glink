// @vitest-environment happy-dom
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecentEntryKind, useRecentEntriesStore } from '../src/ui-state/recent-entries-store.ts';

const openedAt = Date.parse('2026-12-01T10:00:00Z');

describe('Browser-local recently opened workspaces and worktrees', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.spyOn(Date, 'now').mockReturnValue(openedAt);
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads legacy visits and timestamps their next successful opening', async () => {
    /// @case Local v1 history contains an old workspace visit without an opening timestamp.
    /// @expect Preserve its identity, then persist an accurate time when that workspace opens.
    localStorage.setItem('glink.recent-entries.v1', JSON.stringify([
      { kind: RecentEntryKind.workspace, id: 'alpha' },
    ]));
    const recents = useRecentEntriesStore();
    expect(recents.entries).toEqual([{ kind: RecentEntryKind.workspace, id: 'alpha' }]);
    recents.recordWorkspace('alpha');
    await nextTick();
    expect(JSON.parse(localStorage.getItem('glink.recent-entries.v1')!))
      .toEqual([{ kind: RecentEntryKind.workspace, id: 'alpha', openedAt }]);
  });

  it('deduplicates visits and restores their order in a new session', async () => {
    /// @case Open two workspaces and a worktree, then revisit the worktree using forward slashes.
    /// @expect Reload preserves a mixed most-recent-first list without duplicate worktree entries.
    const pinia = createPinia();
    const recents = useRecentEntriesStore(pinia);
    recents.recordWorktree('C:\\repos\\project');
    recents.recordWorkspace('alpha');
    recents.recordWorkspace('beta');
    recents.recordWorktree('C:/repos/project');
    await nextTick();
    disposePinia(pinia);

    const restored = useRecentEntriesStore(createPinia());
    expect(restored.entries).toEqual([
      { kind: RecentEntryKind.worktree, path: 'C:/repos/project', openedAt },
      { kind: RecentEntryKind.workspace, id: 'beta', openedAt },
      { kind: RecentEntryKind.workspace, id: 'alpha', openedAt },
    ]);
  });

  it('removes individual entries and prunes only missing workspace IDs', () => {
    /// @case A workspace is renamed with its ID retained; another disappears from the catalog.
    /// @expect Keep the surviving ID and worktree, then remove only the requested recent entry.
    const recents = useRecentEntriesStore();
    recents.recordWorkspace('renamed');
    recents.recordWorkspace('deleted');
    recents.recordWorktree('/repos/project');
    recents.pruneWorkspaces(['renamed']);
    expect(recents.entries).toEqual([
      { kind: RecentEntryKind.worktree, path: '/repos/project', openedAt },
      { kind: RecentEntryKind.workspace, id: 'renamed', openedAt },
    ]);
    recents.remove({ kind: RecentEntryKind.worktree, path: '/repos/project' });
    expect(recents.entries).toEqual([{ kind: RecentEntryKind.workspace, id: 'renamed', openedAt }]);
  });

  it('bounds the history while preserving recent revisits', () => {
    /// @case Open thirty distinct worktrees and revisit an older one.
    /// @expect Keep only twenty entries; put the revisited tree first without growing the list.
    const recents = useRecentEntriesStore();
    for (let index = 0; index < 30; index++) {
      recents.recordWorktree(`/repos/${index}`);
    }
    expect(recents.entries).toHaveLength(20);
    expect(recents.entries.at(-1))
      .toEqual({ kind: RecentEntryKind.worktree, path: '/repos/10', openedAt });
    recents.recordWorktree('/repos/15');
    expect(recents.entries).toHaveLength(20);
    expect(recents.entries[0])
      .toEqual({ kind: RecentEntryKind.worktree, path: '/repos/15', openedAt });
  });

  it('cleans up deleted worktree roots without dropping similarly named siblings', () => {
    /// @case A successful deletion removes a parent worktree and its nested submodules.
    /// @expect Forget that root and its children, preserving a sibling with the same prefix.
    const recents = useRecentEntriesStore();
    recents.recordWorktree('C:/repos/parent');
    recents.recordWorktree('C:/repos/parent/submodule');
    recents.recordWorktree('C:/repos/parent-other');
    recents.removeWorktrees(['C:\\repos\\parent']);
    expect(recents.entries).toEqual([
      { kind: RecentEntryKind.worktree, path: 'C:/repos/parent-other', openedAt },
    ]);
  });
});
