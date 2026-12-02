import { createHash } from 'node:crypto';
import type { GitCheckoutState } from '@glink/protocol/git';
import { checkCheckoutState } from './checkout.ts';
import { readChangesSnapshot } from './read-changes.ts';
import { runGit } from './run-git.ts';

export async function readHistoryState(repoPath: string, signal?: AbortSignal) {
  const current = await checkCheckoutState(repoPath, signal);
  if (!current.head) {
    throw new Error('The worktree has no HEAD commit.');
  }
  const [changes, diff] = await Promise.all([
    readChangesSnapshot(repoPath, { signal }),
    runGit(repoPath, [
      'diff',
      '--binary',
      '--full-index',
      '--no-ext-diff',
      '--no-textconv',
      'HEAD',
      '--',
    ], { signal, encoding: 'buffer' }),
  ]);
  if (changes.head !== current.head || changes.branch !== current.branch) {
    throw new Error('HEAD changed during the check. Check again.');
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([current, changes.indexFingerprint, changes.unstaged]))
    .update(diff).digest('hex');
  return { current, changes, fingerprint };
}

export function checkHistoryExpectation(
  state: { current: GitCheckoutState; fingerprint: string },
  input: { expected: GitCheckoutState; fingerprint: string },
) {
  if (state.current.head !== input.expected.head || state.current.branch !== input.expected.branch
    || state.fingerprint !== input.fingerprint) {
    throw new Error('HEAD, the index, or local edits changed. Check again before confirming.');
  }
}
