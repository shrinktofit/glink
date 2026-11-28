import { realpath } from 'node:fs/promises';
import process from 'node:process';
import { runGit } from './run-git.ts';

const writes = new Map<string, Promise<void>>();

export async function gitCommonDirectory(repoPath: string, signal?: AbortSignal) {
  const directory = await realpath((await runGit(repoPath, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ], { signal })).trim());
  return process.platform === 'win32' ? directory.toLowerCase() : directory;
}

/** Coordinate Glink's ref/HEAD writes across worktrees without entering other worktree paths. */
export async function withGitReferences<T>(repoPath: string, action: () => Promise<T>) {
  const directory = await gitCommonDirectory(repoPath);
  const result = (writes.get(directory) ?? Promise.resolve()).then(action);
  const settled = result.then(() => undefined, () => undefined);
  writes.set(directory, settled);
  void settled.then(() => {
    if (writes.get(directory) === settled) {
      writes.delete(directory);
    }
  });
  return result;
}
