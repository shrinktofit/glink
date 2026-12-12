import { ref } from 'vue';
import { useStorage } from '@vueuse/core';
import { defineStore } from 'pinia';
import { z } from 'zod';

export enum RecentEntryKind {
  workspace = 'workspace',
  worktree = 'worktree',
}

const maxEntries = 20;
// Persisted v1 entries predate visit timestamps; record a time on their next successful visit.
const openedAt = z.number().int().nonnegative().optional();
const recentEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal(RecentEntryKind.workspace), id: z.string().min(1), openedAt }),
  z.object({ kind: z.literal(RecentEntryKind.worktree), path: z.string().min(1), openedAt }),
]);
export type RecentEntry = z.infer<typeof recentEntrySchema>;

export function recentEntryKey(entry: RecentEntry) {
  return entry.kind === RecentEntryKind.workspace
    ? `workspace:${entry.id}`
    : `worktree:${entry.path}`;
}

export const useRecentEntriesStore = defineStore('recent-entries', () => {
  const storageError = ref('');
  const entries = useStorage<RecentEntry[]>('glink.recent-entries.v1', [], undefined, {
    shallow: true,
    deep: false,
    writeDefaults: false,
    listenToStorageChanges: false,
    serializer: {
      read: (raw) => z.array(recentEntrySchema).max(maxEntries).parse(JSON.parse(raw)),
      write: JSON.stringify,
    },
    onError: (cause: unknown) => {
      storageError.value = String(cause);
    },
  });

  function remember(entry: RecentEntry) {
    const key = recentEntryKey(entry);
    entries.value = [
      { ...entry, openedAt: Date.now() },
      ...entries.value.filter((item) => recentEntryKey(item) !== key),
    ]
      .slice(0, maxEntries);
  }

  function recordWorkspace(id: string) {
    remember({ kind: RecentEntryKind.workspace, id });
  }

  function recordWorktree(path: string) {
    // The caller supplies Git's rootPath, so aliases and subdirectories share its canonical root.
    remember({ kind: RecentEntryKind.worktree, path: path.replaceAll('\\', '/') });
  }

  function remove(entry: RecentEntry) {
    const key = recentEntryKey(entry);
    entries.value = entries.value.filter((item) => recentEntryKey(item) !== key);
  }

  function pruneWorkspaces(ids: readonly string[]) {
    const existing = new Set(ids);
    const retained = entries.value.filter((entry) =>
      entry.kind !== RecentEntryKind.workspace || existing.has(entry.id));
    if (retained.length !== entries.value.length) {
      entries.value = retained;
    }
  }

  function removeWorktrees(paths: readonly string[]) {
    const roots = paths.map((path) => path.replaceAll('\\', '/'));
    entries.value = entries.value.filter((entry) => entry.kind !== RecentEntryKind.worktree
      || !roots.some((root) => entry.path === root
        || entry.path.startsWith(root.endsWith('/') ? root : `${root}/`)));
  }

  return {
    entries,
    storageError,
    recordWorkspace,
    recordWorktree,
    remove,
    pruneWorkspaces,
    removeWorktrees,
  };
});
