import { createHash } from 'node:crypto';
// Electron interprets .asar as an archive; Git metadata must use the real filesystem.
import { promises as fs } from 'original-fs';
import { join } from 'node:path';
import {
  GitDiffType,
  GitOperationKind,
  GitOperationPause,
  type GitOperation,
} from '@glink/protocol/git';
import type { StatusEntry } from './read-changes.ts';
import { runGit } from './run-git.ts';

export async function readOperationFile(path: string, signal?: AbortSignal) {
  try {
    return await fs.readFile(path, { encoding: 'utf8', signal });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

export async function readGitOperation(
  repoPath: string,
  state: { head?: string; entries: StatusEntry[] },
  indexFingerprint: string,
  signal?: AbortSignal,
): Promise<GitOperation | undefined> {
  const names = [
    'rebase-merge/head-name',
    'rebase-apply/head-name',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-apply/applying',
    'sequencer/todo',
  ];
  const paths = (await runGit(repoPath, [
    'rev-parse',
    '--path-format=absolute',
    ...names.flatMap((name) => ['--git-path', name]),
  ], { signal })).trimEnd().split(/\r?\n/u);
  const contents = await Promise.all(paths.map((path) => readOperationFile(path, signal)));
  let kind: GitOperationKind;
  let branch: string | undefined;
  let onto: string | undefined;
  let commit: string | undefined;
  let completed: number | undefined;
  let total: number | undefined;
  let editing = false;
  let paused = false;
  let detail = '';
  if (contents[0] !== undefined || contents[1] !== undefined) {
    kind = GitOperationKind.rebase;
    const index = contents[0] !== undefined ? 0 : 1;
    branch = contents[index]?.trim().replace(/^refs\/heads\//u, '');
    const root = join(paths[index], '..');
    const [
      target,
      number,
      end,
      amend,
      stopped,
      done,
    ] = await Promise.all([
      readOperationFile(join(root, 'onto'), signal),
      readOperationFile(join(root, index === 0 ? 'msgnum' : 'next'), signal),
      readOperationFile(join(root, index === 0 ? 'end' : 'last'), signal),
      readOperationFile(join(root, 'amend'), signal),
      readOperationFile(join(root, 'stopped-sha'), signal),
      readOperationFile(join(root, 'done'), signal),
    ]);
    onto = target?.trim();
    commit = stopped?.trim();
    if (number?.trim() && end?.trim()) {
      completed = Math.max(0, Number(number.trim()) - 1);
      total = Number(end.trim());
    }
    editing = amend !== undefined;
    const command = done?.trimEnd().split('\n').at(-1)?.split(' ')[0];
    paused = command === 'break' || command === 'b' || command === 'exec' || command === 'x';
    detail = [
      target,
      number,
      end,
      amend,
      stopped,
      done,
    ].join('\0');
  } else if (contents[5] !== undefined) {
    kind = GitOperationKind.am;
  } else if (contents[2] !== undefined) {
    kind = GitOperationKind.merge;
    commit = contents[2].trim().split(/\r?\n/u)[0];
  } else if (contents[3] !== undefined) {
    kind = GitOperationKind.cherryPick;
    commit = contents[3].trim();
  } else if (contents[4] !== undefined) {
    kind = GitOperationKind.revert;
    commit = contents[4].trim();
  } else if (contents[6]?.trim()) {
    const instruction = contents[6].split(/\r?\n/u)
      .find((line) => /^(?:pick|revert) /u.test(line));
    if (!instruction) {
      return undefined;
    }
    const [command, revision] = instruction.split(' ');
    kind = command === 'revert' ? GitOperationKind.revert : GitOperationKind.cherryPick;
    commit = revision;
  } else {
    return undefined;
  }
  const conflicts = state.entries.some((entry) => entry.unstaged?.type === GitDiffType.unmerged);
  const unstaged = state.entries.some((entry) => entry.unstaged
    && entry.unstaged.type !== GitDiffType.untracked);
  const staged = state.entries.some((entry) => entry.staged);
  const pause = conflicts
    ? GitOperationPause.conflicts
    : editing
      ? GitOperationPause.edit
      : paused ? GitOperationPause.paused : GitOperationPause.ready;
  const continueBlockedReason = conflicts
    ? '请先解决并暂存所有冲突文件。'
    : unstaged && (kind === GitOperationKind.rebase || kind === GitOperationKind.am)
      ? '还有未暂存的修改，请先保存并暂存处理结果。'
      : editing && staged ? '请先提交或修订当前编辑的提交，再继续变基。' : undefined;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([
      kind,
      state.head,
      indexFingerprint,
      contents,
      detail,
      pause,
    ]))
    .digest('hex');
  return {
    kind,
    pause,
    fingerprint,
    branch,
    onto,
    commit,
    completed,
    total,
    canContinue: continueBlockedReason === undefined,
    continueBlockedReason,
  };
}
