import type { GitResetInput, GitResetPlan } from '@glink/protocol/git';
import { readHistoryState, checkHistoryExpectation } from './history-state.ts';
import { withGitIndex } from './index-queue.ts';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';

export async function prepareReset(
  repoPath: string, target: string, signal?: AbortSignal,
): Promise<GitResetPlan> {
  const state = await readHistoryState(repoPath, signal);
  const type = (await runGit(repoPath, ['cat-file', '-t', target], { signal })).trim();
  if (type !== 'commit') {
    throw new Error('Reset requires a commit.');
  }
  return {
    current: state.current,
    fingerprint: state.fingerprint,
    staged: state.changes.staged.length,
    unstaged: state.changes.unstaged.length,
  };
}

export function resetHead(repoPath: string, input: GitResetInput) {
  return withGitReferences(repoPath, () => withGitIndex(repoPath, async () => {
    const state = await prepareReset(repoPath, input.target);
    checkHistoryExpectation(state, input);
    await runGit(repoPath, [
      'reset',
      `--${input.mode}`,
      '--no-recurse-submodules',
      input.target,
      '--',
    ]);
    return { head: (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim() };
  }));
}
