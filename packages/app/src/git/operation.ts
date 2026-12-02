import {
  GitOperationAction,
  GitOperationKind,
  type GitOperationEvent,
  type GitOperationInput,
  type GitOperationResult,
} from '@glink/protocol/git';
import { withGitIndex } from './index-queue.ts';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';
import { readWorktreeStatus } from './worktree.ts';
import { GitDiffChangedError } from './git-diff-changed-error.ts';
import { runWithGitEditor } from './git-editor.ts';

export function runGitOperation(
  repoPath: string,
  input: GitOperationInput,
  send: (event: GitOperationEvent) => void,
  signal: AbortSignal,
): Promise<GitOperationResult> {
  return withGitReferences(repoPath, () => withGitIndex(repoPath, async () => {
    const before = await readWorktreeStatus(repoPath);
    const operation = before.operation;
    if (operation?.kind !== input.kind || operation.fingerprint !== input.fingerprint) {
      throw new GitDiffChangedError('Git 操作或暂存内容已变化，请刷新后重新检查。');
    }
    if (input.action === GitOperationAction.continue && !operation.canContinue) {
      throw new Error(operation.continueBlockedReason);
    }
    if (input.action === GitOperationAction.skip && operation.kind === GitOperationKind.merge) {
      throw new Error('合并操作不支持跳过。');
    }
    let failure: string | undefined;
    try {
      await runWithGitEditor(send, signal, (env) => runGit(repoPath, [
        operation.kind,
        `--${input.action}`,
      ], {
        env,
        onProgress: (progress) => send({ progress }),
      }));
    } catch (error: unknown) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const status = await readWorktreeStatus(repoPath);
    const proceeded = input.action === GitOperationAction.continue
      ? !before.unstaged.some((file) => file.conflict)
      : input.action === GitOperationAction.skip
        && (operation.commit !== status.operation?.commit
          || operation.completed !== status.operation?.completed);
    const stoppedAtNextConflict = proceeded && status.unstaged.some((file) => file.conflict);
    return { status, error: stoppedAtNextConflict ? undefined : failure };
  }));
}
