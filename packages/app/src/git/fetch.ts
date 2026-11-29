import type { GitFetchInput } from '@glink/protocol/git';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';

export function fetchRepository(repoPath: string, input: GitFetchInput) {
  return withGitReferences(repoPath, async () => {
    await runGit(repoPath, [
      'fetch',
      ...(input.remote === undefined ? ['--all'] : ['--', input.remote]),
    ]);
  });
}
