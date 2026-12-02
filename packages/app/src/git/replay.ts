import { Buffer } from 'node:buffer';
// Electron treats .asar paths as archives; Git indices and worktrees need the real filesystem.
import { promises as fs } from 'original-fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GitDiffType,
  GitReplayOperation,
  PreflightState,
  type GitReplayTarget,
  type GitReplayInput,
  type GitReplayPlan,
  type GitReplayEvent,
  type GitReplayResult,
} from '@glink/protocol/git';
import { readHistoryState, checkHistoryExpectation } from './history-state.ts';
import { gitIndexPath, withGitIndex } from './index-queue.ts';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';

async function readIndexTree(repoPath: string, signal?: AbortSignal) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'glink-replay-index-'));
  const index = join(directory, 'index');
  const env = { GIT_INDEX_FILE: index };
  try {
    try {
      await fs.copyFile(await gitIndexPath(repoPath, signal), index);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      await runGit(repoPath, ['read-tree', '--empty'], { env, signal });
    }
    return (await runGit(repoPath, ['write-tree'], { env, signal })).trim();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function inspectReplay(repoPath: string, input: GitReplayTarget, signal?: AbortSignal) {
  if (new Set(input.commits.map((commit) => commit.sha)).size !== input.commits.length) {
    throw new Error('Each commit may only be selected once.');
  }
  const state = await readHistoryState(repoPath, signal);
  const plan: GitReplayPlan = {
    current: state.current,
    fingerprint: state.fingerprint,
    steps: input.commits.map(({ sha }) => ({ sha, subject: '', state: PreflightState.pending })),
    canExecute: false,
  };
  let patch: Buffer = Buffer.alloc(0);
  if (input.commit && (state.changes.staged.length
    || state.changes.unstaged.some((file) => file.type !== GitDiffType.untracked))) {
    plan.error = '直接提交需要干净的暂存区和工作树。可取消直接提交，将改动应用到未暂存区。';
    return { plan, patch };
  }
  const originalTree = await readIndexTree(repoPath, signal);
  let tree = originalTree;
  for (const [index, commit] of input.commits.entries()) {
    const step = plan.steps[index];
    const [sha, parents, subject] = (await runGit(repoPath, [
      'show',
      '--no-patch',
      '--format=%H%x00%P%x00%s',
      commit.sha,
    ], { signal })).trimEnd().split('\0');
    if (sha !== commit.sha) {
      throw new Error('Replay requires commit objects.');
    }
    step.subject = subject;
    const parentShas = parents ? parents.split(' ') : [];
    if ((parentShas.length > 1 && (!commit.mainline || commit.mainline > parentShas.length))
      || (parentShas.length <= 1 && commit.mainline !== undefined)) {
      step.state = PreflightState.error;
      step.error = '合并提交需要选择有效的主线父提交。';
      return { plan, patch };
    }
    const parent = parentShas[(commit.mainline ?? 1) - 1]
      ?? (await runGit(repoPath, [
        'hash-object',
        '-w',
        '-t',
        'tree',
        '--stdin',
      ], { signal })).trim();
    const base = input.operation === GitReplayOperation.cherryPick ? parent : sha;
    const incoming = input.operation === GitReplayOperation.cherryPick ? sha : parent;
    let merged: string;
    try {
      merged = (await runGit(repoPath, [
        'merge-tree',
        '--write-tree',
        '--name-only',
        '--no-messages',
        '-z',
        `--merge-base=${base}`,
        tree,
        incoming,
      ], { signal })).split('\0')[0].trim();
    } catch (error: unknown) {
      if ((error as { code?: number }).code !== 1) {
        throw error;
      }
      step.state = PreflightState.error;
      step.conflicts = (error as { stdout: string }).stdout.split('\0').slice(1).filter(Boolean);
      step.error = '存在合并冲突，尚未修改工作树。';
      return { plan, patch };
    }
    step.empty = merged === tree;
    step.state = PreflightState.ok;
    if (step.empty && input.commit) {
      step.state = PreflightState.error;
      step.error = '该提交没有待应用的改动，无法直接创建提交。';
      return { plan, patch };
    }
    tree = merged;
  }
  patch = await runGit(repoPath, [
    'diff',
    '--binary',
    '--full-index',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    originalTree,
    tree,
    '--',
  ], { signal, encoding: 'buffer' });
  if (!input.commit) {
    const raw = await runGit(repoPath, [
      'diff',
      '--raw',
      '-z',
      originalTree,
      tree,
      '--',
    ], { signal });
    if (raw.split('\0').some((record) =>
      /^:(?:160000 [0-7]{6}|[0-7]{6} 160000) /u.test(record))) {
      plan.error = '不提交模式无法将子模块指针保存为未暂存改动，请改用直接提交。';
      return { plan, patch };
    }
  }
  if (patch.length) {
    try {
      await runGit(repoPath, [
        'apply',
        '--check',
        '--whitespace=nowarn',
        '-',
      ], {
        input: patch,
        signal,
      });
    } catch (error: unknown) {
      if (typeof (error as { code?: unknown }).code !== 'number') {
        throw error;
      }
      plan.error = error instanceof Error ? error.message : String(error);
      return { plan, patch };
    }
  }
  plan.canExecute = true;
  return { plan, patch };
}

export async function prepareReplay(
  repoPath: string, input: GitReplayTarget, signal?: AbortSignal,
) {
  return (await inspectReplay(repoPath, input, signal)).plan;
}

export function replayCommits(
  repoPath: string,
  input: GitReplayInput,
  send: (event: GitReplayEvent) => void,
): Promise<GitReplayResult> {
  return withGitReferences(repoPath, () => withGitIndex(repoPath, async () => {
    const { plan, patch } = await inspectReplay(repoPath, input);
    checkHistoryExpectation(plan, input);
    if (!plan.canExecute) {
      throw new Error(plan.error ?? plan.steps.find((step) => step.error)?.error
        ?? 'The selected commits cannot be applied without conflicts.');
    }
    checkHistoryExpectation(await readHistoryState(repoPath), input);
    if (!input.commit) {
      send({ progress: { sha: input.commits[0].sha, completed: false } });
      if (patch.length) {
        // Applying to the worktree only leaves the real index, including prior staging, untouched.
        await runGit(repoPath, ['apply', '--whitespace=nowarn', '-'], { input: patch });
      }
      for (const commit of input.commits) {
        send({ progress: { sha: commit.sha, completed: true } });
      }
    } else {
      for (const commit of input.commits) {
        send({ progress: { sha: commit.sha, completed: false } });
        await runGit(repoPath, [
          input.operation,
          '--no-edit',
          ...(commit.mainline ? ['--mainline', String(commit.mainline)] : []),
          commit.sha,
        ]);
        send({ progress: { sha: commit.sha, completed: true } });
      }
    }
    return {
      head: (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim(),
      committed: input.commit,
    };
  }));
}
