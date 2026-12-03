import { join } from 'node:path';
import { HTTPException } from 'hono/http-exception';
// Electron treats .asar as an archive; inspect worktree paths on the real filesystem.
import { promises as fs } from 'original-fs';
import { GitDiffType, type GitDiscardInput } from '@glink/protocol/git';
import { withGitIndex } from './index-queue.ts';
import { readChangesSnapshot, readStatusEntries } from './read-changes.ts';
import { runGit } from './run-git.ts';

async function checkDiscardPath(repoPath: string, path: string) {
  const components = path.split('/');
  let absolute = repoPath;
  for (let index = 0; index < components.length; index++) {
    absolute = join(absolute, components[index]);
    let info;
    try {
      info = await fs.lstat(absolute);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw error;
    }
    const leaf = index === components.length - 1;
    if ((!leaf && info.isSymbolicLink()) || (leaf && info.isDirectory())) {
      throw new HTTPException(409, {
        message: `Cannot discard through a symbolic link, junction or replacement directory: ${path}`,
      });
    }
  }
}

async function cleanUntrackedFiles(repoPath: string, paths: readonly string[]) {
  // clean has no --pathspec-from-file; keep each literal file batch below Windows' command limit.
  let batch: string[] = [];
  let length = 0;
  for (const path of paths) {
    if (batch.length && length + path.length > 8000) {
      await runGit(repoPath, [
        'clean',
        '-f',
        '--',
        ...batch,
      ]);
      batch = [];
      length = 0;
    }
    batch.push(path);
    length += path.length + 3;
  }
  if (batch.length) {
    await runGit(repoPath, [
      'clean',
      '-f',
      '--',
      ...batch,
    ]);
  }
}

export async function discardChanges(repoPath: string, input: GitDiscardInput) {
  const root = (await runGit(repoPath, ['rev-parse', '--show-toplevel'])).trimEnd();
  return withGitIndex(root, async (indexPath) => {
    const status = await readStatusEntries(root);
    const entries = new Map(status.entries.filter((entry) => entry.unstaged)
      .map((entry) => [entry.unstaged!.path, entry]));
    const tracked: string[] = [];
    const untracked: string[] = [];
    for (const path of new Set(input.paths)) {
      const entry = entries.get(path);
      if (!entry?.unstaged) {
        throw new HTTPException(409, {
          message: `File is no longer in the unstaged change list. Refresh and try again: ${path}`,
        });
      }
      if (entry.embedded || entry.unstaged.conflict || path.endsWith('/')
        || [entry.headMode, entry.indexMode, entry.worktreeMode].includes('160000')) {
        throw new HTTPException(409, {
          message: `Discard is not available for conflicts, submodules or nested repositories: ${path}`,
        });
      }
      await checkDiscardPath(root, path);
      (entry.unstaged.type === GitDiffType.untracked ? untracked : tracked).push(path);
    }
    if (tracked.length) {
      await runGit(root, [
        'restore',
        '--worktree',
        '--no-recurse-submodules',
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ], { input: `${tracked.join('\0')}\0` });
    }
    await cleanUntrackedFiles(root, untracked);
    return readChangesSnapshot(root, { indexPath, submodules: true });
  });
}
