import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import {
  GitCheckoutIssue,
  GitDiffType,
  type GitCheckoutFailure,
  type GitCheckoutInput,
  type GitCheckoutPlan,
  type GitCheckoutResult,
} from '@glink/protocol/git';
import { withGitIndex } from './index-queue.ts';
import { withGitReferences } from './reference-queue.ts';
import { readStatusEntries } from './read-changes.ts';
import { runGit } from './run-git.ts';

export class GitCheckoutError extends Error {
  constructor(message: string, checkout: GitCheckoutFailure) {
    super(message);
    this.checkout = checkout;
  }

  readonly checkout: GitCheckoutFailure;
}

async function containsCommit(
  repoPath: string, tip: string, commit: string, signal?: AbortSignal,
) {
  try {
    await runGit(repoPath, [
      'merge-base',
      '--is-ancestor',
      commit,
      tip,
    ], { signal });
    return true;
  } catch (error: unknown) {
    if ((error as { code?: number }).code === 1) {
      return false;
    }
    throw error;
  }
}

async function readBranchNames(repoPath: string, signal?: AbortSignal) {
  const output = await runGit(repoPath, [
    'for-each-ref',
    '--format=%(refname:strip=2)',
    'refs/heads/',
  ], { signal });
  return output.trim().split(/\r?\n/).filter(Boolean);
}

async function readBranchNameIssue(
  repoPath: string, name: string, existing: readonly string[], signal?: AbortSignal,
) {
  if (existing.includes(name)) {
    return GitCheckoutIssue.branchExists;
  }
  if (existing.some((branch) => branch.startsWith(`${name}/`) || name.startsWith(`${branch}/`))) {
    return GitCheckoutIssue.branchNameConflict;
  }
  try {
    // Enumeration omits dangling symbolic refs; --exists still detects their occupied names.
    await runGit(repoPath, ['show-ref', '--exists', `refs/heads/${name}`], { signal });
    return GitCheckoutIssue.branchExists;
  } catch (error: unknown) {
    if ((error as { code?: number }).code === 2) {
      return undefined;
    }
    throw error;
  }
}

export async function checkCheckoutState(repoPath: string, signal?: AbortSignal) {
  const [state, gitDir] = await Promise.all([
    readStatusEntries(repoPath, undefined, signal),
    runGit(repoPath, ['rev-parse', '--absolute-git-dir'], { signal }),
  ]);
  if (state.entries.some((entry) => entry.unstaged?.type === GitDiffType.unmerged)) {
    throw new GitCheckoutError('工作树存在未解决的冲突，请先完成冲突处理。', {
      issue: GitCheckoutIssue.blocked,
    });
  }
  const operations = [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'BISECT_START',
  ];
  for (const marker of operations) {
    try {
      await lstat(join(gitDir.trim(), marker));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      throw error;
    }
    throw new GitCheckoutError(`当前有未完成的 Git 操作（${marker}），请先完成或中止它。`, {
      issue: GitCheckoutIssue.blocked,
    });
  }
  return { head: state.head, branch: state.branch };
}

/** Shared preflight: evaluate the old HEAD against the destination and surviving roots. */
export async function prepareCheckout(
  repoPath: string, target: string, signal?: AbortSignal,
): Promise<GitCheckoutPlan> {
  const [current, objectType] = await Promise.all([
    checkCheckoutState(repoPath, signal),
    runGit(repoPath, ['cat-file', '-t', target], { signal }),
  ]);
  if (objectType.trim() !== 'commit') {
    throw new GitCheckoutError('检出目标必须是提交。', { issue: GitCheckoutIssue.blocked });
  }
  const plan: GitCheckoutPlan = { target, current };
  if (!current.head || current.branch
    || await containsCommit(repoPath, target, current.head, signal)) {
    return plan;
  }
  const refs = await runGit(repoPath, [
    'for-each-ref',
    `--contains=${current.head}`,
    '--format=%(refname)',
  ], { signal });
  if (refs.trim()) {
    return plan;
  }
  const [worktrees, root] = await Promise.all([
    runGit(repoPath, [
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], { signal }),
    runGit(repoPath, ['rev-parse', '--show-toplevel'], { signal }),
  ]);
  const currentPath = root.trim().replaceAll('\\', '/');
  for (const record of worktrees.split('\0\0').filter(Boolean)) {
    const fields = record.split('\0');
    const path = fields.find((field) => field.startsWith('worktree '))!.slice(9);
    const own = process.platform === 'win32'
      ? path.toLowerCase() === currentPath.toLowerCase()
      : path === currentPath;
    const head = fields.find((field) => field.startsWith('HEAD '))?.slice(5);
    if (!own && head && !/^0+$/.test(head)
      && await containsCommit(repoPath, head, current.head, signal)) {
      return plan;
    }
  }
  const names = await readBranchNames(repoPath, signal);
  const base = `detached-backup-${current.head.slice(0, 8)}`;
  let name = base;
  for (let suffix = 2; await readBranchNameIssue(repoPath, name, names, signal); suffix++) {
    name = `${base}-${suffix}`;
  }
  return { ...plan, backupBranch: name };
}

async function createCheckoutBackup(repoPath: string, input: GitCheckoutInput) {
  const plan = await prepareCheckout(repoPath, input.target);
  if (plan.current.head !== input.expected.head || plan.current.branch !== input.expected.branch) {
    throw new GitCheckoutError('当前 HEAD 已变化，请重新检查后再检出。', {
      issue: GitCheckoutIssue.stateChanged,
    });
  }
  if (plan.backupBranch && input.backupBranch === undefined) {
    throw new GitCheckoutError('当前提交已失去其他引用的保护，请先创建备份分支。', {
      issue: GitCheckoutIssue.backupRequired,
    });
  }
  if (input.backupBranch === undefined) {
    return undefined;
  }
  const name = input.backupBranch;
  try {
    // Validate a literal branch name; do not expand @{-1} as --branch would.
    if (!name || name.startsWith('-') || name === 'HEAD') {
      throw new GitCheckoutError('请输入有效的分支名。', {
        issue: GitCheckoutIssue.invalidBranchName,
      });
    }
    await runGit(repoPath, ['check-ref-format', `refs/heads/${name}`]);
  } catch (error: unknown) {
    if (error instanceof GitCheckoutError || (error as { code?: number }).code === 1) {
      throw new GitCheckoutError('请输入有效的分支名。', {
        issue: GitCheckoutIssue.invalidBranchName,
      });
    }
    throw error;
  }
  if (!plan.current.head) {
    throw new GitCheckoutError('当前没有可备份的提交，请重新检查。', {
      issue: GitCheckoutIssue.stateChanged,
    });
  }
  try {
    // Create only, without following a symbolic ref to a different branch.
    await runGit(repoPath, [
      'update-ref',
      '--no-deref',
      '-m',
      'glink: backup before checkout',
      `refs/heads/${name}`,
      plan.current.head,
      '0'.repeat(plan.current.head.length),
    ]);
  } catch (error: unknown) {
    const issue = await readBranchNameIssue(repoPath, name, await readBranchNames(repoPath));
    if (issue) {
      throw new GitCheckoutError(issue === GitCheckoutIssue.branchExists
        ? '分支名已存在，请重新输入。'
        : '分支名与已有分支冲突，请重新输入。', { issue });
    }
    throw error;
  }
  return name;
}

/** Serialize, protect the source HEAD, and report retained backups for any checkout action. */
export function checkoutWithProtection(
  repoPath: string, input: GitCheckoutInput, switchHead: () => Promise<unknown>,
) {
  return withGitReferences(repoPath, () =>
    withGitIndex(repoPath, async (): Promise<GitCheckoutResult> => {
      const backupBranch = await createCheckoutBackup(repoPath, input);
      try {
        // Recheck after backup creation as external Git clients do not share our queue.
        const current = await checkCheckoutState(repoPath);
        if (current.head !== input.expected.head || current.branch !== input.expected.branch) {
          throw new GitCheckoutError('当前 HEAD 已变化，请重新检查后再检出。', {
            issue: GitCheckoutIssue.stateChanged,
          });
        }
        await switchHead();
        const head = (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim();
        return { head, backupBranch };
      } catch (error: unknown) {
        throw new GitCheckoutError(error instanceof Error ? error.message : String(error), {
          issue: error instanceof GitCheckoutError ? error.checkout.issue : GitCheckoutIssue.failed,
          backupBranch,
        });
      }
    }));
}

export function checkoutDetached(repoPath: string, input: GitCheckoutInput) {
  return checkoutWithProtection(repoPath, input, () => runGit(repoPath, [
    'switch',
    '--detach',
    '--no-recurse-submodules',
    '--no-overwrite-ignore',
    input.target,
  ]));
}
