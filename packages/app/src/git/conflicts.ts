import { createHash } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
// Electron interprets .asar as an archive; conflict files require the real filesystem.
import { promises as fs } from 'original-fs';
import { dirname, join } from 'node:path';
import {
  GitConflictChoice,
  GitOperationKind,
  type GitConflictDiff,
  type GitConflictSaveInput,
  type GitConflictVersion,
} from '@glink/protocol/git';
import { GitDiffChangedError } from './git-diff-changed-error.ts';
import { readChangesSnapshot, readStatusEntries } from './read-changes.ts';
import { withGitIndex } from './index-queue.ts';
import { runGit } from './run-git.ts';
import { readGitOperation } from './read-operation.ts';

export const conflictMarkers = /^(?:<{7,}(?: |$)|={7,}$|>{7,}(?: |$)|\|{7,}(?: |$))/mu;

function normalizeMergeLabels(value: string) {
  return value.replaceAll('\r\n', '\n')
    .replace(/^<{7,}.*$/gmu, '<<<<<<<')
    .replace(/^>{7,}.*$/gmu, '>>>>>>>')
    .replace(/^\|{7,}.*$/gmu, '|||||||');
}

async function isUnmodifiedMergeResult(
  repoPath: string, result: string, versions: GitConflictDiff['versions'], signal?: AbortSignal,
) {
  if (!versions.base || !versions.current || !versions.incoming || !conflictMarkers.test(result)) {
    return false;
  }
  let automatic: string;
  try {
    automatic = await runGit(repoPath, [
      'merge-file',
      '--stdout',
      '--object-id',
      versions.current.oid,
      versions.base.oid,
      versions.incoming.oid,
    ], { signal });
  } catch (error: unknown) {
    // merge-file exits with the number of conflicts while returning the complete result.
    const failure = error as { code?: number; stdout?: string };
    if (!failure.code || failure.code < 1 || failure.code > 127
      || typeof failure.stdout !== 'string') {
      throw error;
    }
    automatic = failure.stdout;
  }
  return normalizeMergeLabels(automatic) === normalizeMergeLabels(result);
}

async function checkConflictParents(repoPath: string, path: string) {
  let parent = repoPath;
  for (const component of path.split('/').slice(0, -1)) {
    parent = join(parent, component);
    try {
      const info = await fs.lstat(parent);
      if (info.isSymbolicLink()) {
        throw new Error('不能通过符号链接或 Junction 写入冲突文件。');
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        break;
      }
      throw error;
    }
  }
}

async function readRevision(repoPath: string, revision: string, signal?: AbortSignal) {
  try {
    const [sha, subject] = (await runGit(repoPath, [
      'show',
      '--no-patch',
      '--format=%H%x00%s',
      revision,
    ], { signal })).trimEnd().split('\0');
    return { sha, subject };
  } catch (error: unknown) {
    if ((error as { code?: number }).code === 128) {
      const exists = await runGit(repoPath, [
        'rev-parse',
        '--verify',
        '--quiet',
        revision,
      ], { signal })
        .then(() => true, (cause: unknown) => {
          if ((cause as { code?: number }).code === 1) {
            return false;
          }
          throw cause;
        });
      if (!exists) {
        return undefined;
      }
    }
    throw error;
  }
}

export async function readConflictDiff(
  repoPath: string, path: string, signal?: AbortSignal,
): Promise<GitConflictDiff> {
  const status = await readStatusEntries(repoPath, [path], signal);
  const file = status.entries.find((entry) => entry.unstaged?.path === path)?.unstaged;
  if (!file?.conflict) {
    throw new GitDiffChangedError('此文件已不再处于冲突状态，请刷新后重试。');
  }
  await checkConflictParents(repoPath, path);
  const versions = file.conflict;
  let text = true;
  let reason: string | undefined;
  const readVersion = async (version?: GitConflictVersion) => {
    if (!version) {
      return '';
    }
    if (version.mode !== '100644' && version.mode !== '100755') {
      text = false;
      reason = version.mode === '160000'
        ? '子模块指针冲突需要先在子模块中完成合并，保持子模块干净后再处理指针。'
        : '此冲突涉及文件类型或符号链接，请选择需要保留的版本。';
      return '';
    }
    const buffer = await runGit(repoPath, ['cat-file', 'blob', version.oid], {
      signal,
      encoding: 'buffer',
    });
    try {
      if (buffer.includes(0)) {
        throw new TypeError('Binary content');
      }
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
      text = false;
      reason = '此文件不是 UTF-8 文本，请选择需要保留的版本。';
      return '';
    }
  };
  const [base, current, incoming] = await Promise.all([
    readVersion(versions.base),
    readVersion(versions.current),
    readVersion(versions.incoming),
  ]);
  let bytes: Uint8Array = new Uint8Array();
  let kind = 'missing';
  let mode = 0;
  try {
    const absolute = join(repoPath, path);
    const info = await fs.lstat(absolute);
    mode = info.mode;
    if (info.isSymbolicLink()) {
      kind = 'link';
      bytes = new TextEncoder().encode(await fs.readlink(absolute));
      text = false;
    } else if (info.isFile()) {
      kind = 'file';
      bytes = await fs.readFile(absolute, { signal });
    } else {
      kind = 'directory';
      text = false;
    }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
  let result = '';
  if (text) {
    try {
      if (bytes.includes(0)) {
        throw new TypeError('Binary content');
      }
      result = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
      text = false;
      reason = '工作文件不是 UTF-8 文本，请选择需要保留的版本。';
    }
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([versions, kind, mode])).update(bytes).digest('hex');
  const operation = await readGitOperation(repoPath, status, 'diff', signal);
  const unmodifiedMergeResult = text
    && await isUnmodifiedMergeResult(repoPath, result, versions, signal);
  const [currentRevision, incomingRevision] = await Promise.all([
    status.head ? readRevision(repoPath, status.head, signal) : undefined,
    operation?.commit && operation.kind !== GitOperationKind.revert
      ? readRevision(repoPath, operation.commit, signal)
      : undefined,
  ]);
  return {
    fingerprint,
    base,
    current,
    incoming,
    result,
    text,
    unmodifiedMergeResult,
    reason,
    versions,
    currentRevision,
    incomingRevision,
  };
}

export function saveConflict(repoPath: string, input: GitConflictSaveInput) {
  return withGitIndex(repoPath, async () => {
    const diff = await readConflictDiff(repoPath, input.path);
    if (diff.fingerprint !== input.fingerprint) {
      throw new GitDiffChangedError('冲突内容或索引已变化，未覆盖文件。请刷新后重新检查。');
    }
    if ([diff.versions.base, diff.versions.current, diff.versions.incoming]
      .some((version) => version?.mode === '160000')) {
      throw new Error('请先在子模块中完成合并，并保持子模块干净后处理指针。');
    }
    if (input.choice !== undefined) {
      const version = input.choice === GitConflictChoice.current
        ? diff.versions.current
        : input.choice === GitConflictChoice.incoming ? diff.versions.incoming : undefined;
      if (version) {
        await runGit(repoPath, [
          'checkout',
          input.choice === GitConflictChoice.current ? '--ours' : '--theirs',
          '--',
          input.path,
        ]);
        await runGit(repoPath, ['add', '--', input.path]);
      } else {
        await runGit(repoPath, [
          'rm',
          '-f',
          '--',
          input.path,
        ]);
      }
    } else {
      if (!diff.text) {
        throw new Error(diff.reason ?? '此冲突不能作为文本编辑。');
      }
      if (input.stage && conflictMarkers.test(input.content!)) {
        throw new HTTPException(409, {
          message: '文件仍有冲突标记，请先完成冲突处理再标记为已解决。',
        });
      }
      await checkConflictParents(repoPath, input.path);
      const path = join(repoPath, input.path);
      await fs.mkdir(dirname(path), { recursive: true });
      await fs.writeFile(path, input.content!, {
        encoding: 'utf8',
        mode: diff.versions.current?.mode === '100755'
          || diff.versions.incoming?.mode === '100755'
          ? 0o755
          : 0o644,
      });
      if (input.stage) {
        await runGit(repoPath, ['add', '--', input.path]);
      }
    }
    return readChangesSnapshot(repoPath, { submodules: true });
  });
}
