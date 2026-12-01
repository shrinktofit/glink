import { onWatcherCleanup, shallowRef, watch } from 'vue';
import type { GitWorktree, WorktreeModificationStatus } from '@glink/protocol/git';
import type { GitService } from './git-service.ts';

export type WorktreeModificationResult = WorktreeModificationStatus | { error: string };

export function useWorktreeModifications(
  git: GitService, getWorktrees: () => readonly GitWorktree[],
) {
  const modifications = shallowRef<Record<string, WorktreeModificationResult>>({});

  watch(getWorktrees, async (worktrees) => {
    const request = new AbortController();
    onWatcherCleanup(() => request.abort());
    const paths = new Set(worktrees.map((worktree) => worktree.path));
    modifications.value = Object.fromEntries(
      Object.entries(modifications.value).filter(([path]) => paths.has(path)),
    );
    const pending = worktrees.filter((worktree) =>
      !worktree.current && !worktree.bare && !worktree.prunable);
    let nextIndex = 0;

    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (!request.signal.aborted) {
        const worktree = pending[nextIndex++];
        if (!worktree) {
          return;
        }
        let result: WorktreeModificationResult;
        try {
          result = await git.getWorktreeModification(worktree.path, request.signal);
        } catch (cause: unknown) {
          result = { error: String(cause) };
        }
        if (!request.signal.aborted) {
          modifications.value = { ...modifications.value, [worktree.path]: result };
        }
      }
    }));
  }, { immediate: true });

  return modifications;
}
