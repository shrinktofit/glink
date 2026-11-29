import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { GitDiffType, type GitDiffHunk, type GitLineRange } from '@glink/protocol/git';
import { selectDiffLines } from '@glink/utils/select-diff-lines';
import type { StatusEntry } from './read-changes.ts';
import { runGit } from './run-git.ts';

export async function readIndexPatch(
  repoPath: string,
  entry: StatusEntry,
  staged: boolean,
  signal?: AbortSignal,
) {
  const file = staged ? entry.staged : entry.unstaged;
  if (!file || file.originalPath || entry.embedded
    || file.type === GitDiffType.unmerged || file.type === GitDiffType.typeChanged
    || [entry.headMode, entry.indexMode, entry.worktreeMode].includes('160000')) {
    return undefined;
  }
  const args = [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--full-index',
    '--unified=3',
    '--inter-hunk-context=0',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    ...(staged ? ['--cached'] : []),
    ...(file.type === GitDiffType.untracked ? ['--no-index', '--', '/dev/null'] : ['--']),
    file.path,
  ];
  let patch: Buffer;
  try {
    patch = await runGit(repoPath, args, { signal, encoding: 'buffer' });
  } catch (cause: unknown) {
    const failure = cause as { code?: number; stdout: Buffer };
    // git diff --no-index reports differences with exit status 1.
    if (file.type !== GitDiffType.untracked || failure.code !== 1) {
      throw cause;
    }
    patch = failure.stdout;
  }
  const starts: Array<{ offset: number; range: GitDiffHunk }> = [];
  const header: Buffer[] = [];
  for (let offset = 0; offset < patch.length;) {
    const newline = patch.indexOf(10, offset);
    const end = newline < 0 ? patch.length : newline;
    const line = patch.subarray(offset, end).toString('ascii');
    const match = /^@@ -(?<originalStart>\d+)(?:,(?<originalLines>\d+))? \+(?<modifiedStart>\d+)(?:,(?<modifiedLines>\d+))? @@/u.exec(line);
    if (match?.groups) {
      starts.push({
        offset,
        range: {
          originalStart: Number(match.groups.originalStart),
          originalLines: Number(match.groups.originalLines ?? 1),
          modifiedStart: Number(match.groups.modifiedStart),
          modifiedLines: Number(match.groups.modifiedLines ?? 1),
        },
      });
    } else if (!starts.length && !/^(?:old|new) mode \d+$/u.test(line)) {
      // Content hunks must not stage or unstage a separate executable-bit change.
      header.push(patch.subarray(offset, Math.min(patch.length, end + 1)));
    }
    offset = end + 1;
  }
  if (!starts.length) {
    return undefined;
  }
  const hunks = starts.map((start, index) => {
    const bytes = patch.subarray(start.offset, starts[index + 1]?.offset ?? patch.length);
    return { range: start.range, patch: bytes, ...readHunkLines(bytes, start.range) };
  });
  return {
    fingerprint: createHash('sha256').update(patch).digest('hex'),
    header: Buffer.concat(header),
    hunks,
  };
}

interface PatchLine {
  type: ' ' | '+' | '-';
  bytes: Buffer;
}

function patchLines(bytes: Buffer) {
  const lines: Buffer[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const newline = bytes.indexOf(10, offset);
    const end = newline < 0 ? bytes.length : newline + 1;
    lines.push(bytes.subarray(offset, end));
    offset = end;
  }
  return lines;
}

function readHunkLines(bytes: Buffer, range: GitDiffHunk) {
  const lines: PatchLine[] = [];
  for (const line of patchLines(bytes).slice(1)) {
    if (line[0] === 92) {
      const previous = lines.at(-1)!;
      previous.bytes = Buffer.concat([previous.bytes, line]);
    } else {
      const type = String.fromCharCode(line[0]);
      if (type !== ' ' && type !== '+' && type !== '-') {
        throw new Error('Unexpected line in Git text patch.');
      }
      lines.push({ type, bytes: line });
    }
  }
  const changes: GitDiffHunk[] = [];
  let original = range.originalStart + (range.originalLines === 0 ? 1 : 0);
  let modified = range.modifiedStart + (range.modifiedLines === 0 ? 1 : 0);
  let change: GitDiffHunk | undefined;

  function finishChange() {
    if (change) {
      changes.push({
        ...change,
        originalStart: change.originalStart - (change.originalLines === 0 ? 1 : 0),
        modifiedStart: change.modifiedStart - (change.modifiedLines === 0 ? 1 : 0),
      });
      change = undefined;
    }
  }

  for (const line of lines) {
    if (line.type === ' ') {
      finishChange();
    } else {
      change ??= {
        originalStart: original,
        originalLines: 0,
        modifiedStart: modified,
        modifiedLines: 0,
      };
      if (line.type === '-') {
        change.originalLines++;
      } else {
        change.modifiedLines++;
      }
    }
    original += line.type === '+' ? 0 : 1;
    modified += line.type === '-' ? 0 : 1;
  }
  finishChange();
  return { lines, changes };
}

/** Build a partial patch from Git's original bytes; range pairing is shared with the UI. */
export function formatIndexSelectionPatch(
  patch: NonNullable<Awaited<ReturnType<typeof readIndexPatch>>>,
  ranges: readonly GitLineRange[],
  reverse: boolean,
) {
  const selected = selectDiffLines(patch.hunks.flatMap((hunk) => hunk.changes), ranges);
  const hunks: Buffer[] = [];
  let delta = 0;
  let partialNewFile = false;
  let partialDeletedFile = false;
  for (const hunk of patch.hunks) {
    let original = hunk.range.originalStart + (hunk.range.originalLines === 0 ? 1 : 0);
    let modified = hunk.range.modifiedStart + (hunk.range.modifiedLines === 0 ? 1 : 0);
    let originalLines = 0;
    let modifiedLines = 0;
    let hasChanges = false;
    const lines: Buffer[] = [];
    for (const line of selectionPatchLines(hunk.lines, modified, selected, reverse)) {
      const included = line.type === '-'
        ? selected.some((range) => range.originalLines > 0
          && original >= range.originalStart
          && original < range.originalStart + range.originalLines)
        : line.type === '+' && selected.some((range) => range.modifiedLines > 0
          && modified >= range.modifiedStart
          && modified < range.modifiedStart + range.modifiedLines);
      if (line.type === ' ' || included) {
        lines.push(line.bytes);
        originalLines += line.type === '+' ? 0 : 1;
        modifiedLines += line.type === '-' ? 0 : 1;
        hasChanges ||= included;
      } else if (line.type === (reverse ? '+' : '-')) {
        lines.push(Buffer.concat([Buffer.from(' '), line.bytes.subarray(1)]));
        originalLines++;
        modifiedLines++;
      }
      original += line.type === '+' ? 0 : 1;
      modified += line.type === '-' ? 0 : 1;
    }
    if (!hasChanges) {
      continue;
    }
    const originalStart = reverse
      ? hunk.range.modifiedStart - delta
      + (modifiedLines === 0 ? 1 : 0) - (originalLines === 0 ? 1 : 0)
      : hunk.range.originalStart;
    const modifiedStart = reverse
      ? hunk.range.modifiedStart
      : originalStart + delta + (originalLines === 0 ? 1 : 0) - (modifiedLines === 0 ? 1 : 0);
    hunks.push(Buffer.concat([
      Buffer.from(`@@ -${originalStart},${originalLines} +${modifiedStart},${modifiedLines} @@\n`),
      ...lines,
    ]));
    delta += modifiedLines - originalLines;
    partialNewFile ||= reverse && originalLines > 0;
    partialDeletedFile ||= !reverse && modifiedLines > 0;
  }
  if (!hunks.length) {
    return undefined;
  }
  const header = patchLines(patch.header);
  const originalHeader = header.find((line) => line.subarray(0, 4).toString() === '--- ')!;
  const modifiedHeader = header.find((line) => line.subarray(0, 4).toString() === '+++ ')!;
  const outputHeader = header.flatMap((line) => {
    const text = line.toString('ascii');
    if (text.startsWith('index ')
      || (partialNewFile && text.startsWith('new file mode '))
      || (partialDeletedFile && text.startsWith('deleted file mode '))) {
      return [];
    }
    if (partialNewFile && text === '--- /dev/null\n') {
      return [otherFileHeader(modifiedHeader, true)];
    }
    if (partialDeletedFile && text === '+++ /dev/null\n') {
      return [otherFileHeader(originalHeader, false)];
    }
    return [line];
  });
  return Buffer.concat([...outputHeader, ...hunks]);
}

function otherFileHeader(line: Buffer, original: boolean) {
  const path = Buffer.from(line.subarray(4));
  path[path[0] === 34 ? 1 : 0] = original ? 97 : 98;
  return Buffer.concat([Buffer.from(original ? '--- ' : '+++ '), path]);
}

function selectionPatchLines(
  source: readonly PatchLine[],
  modifiedLine: number,
  selected: readonly GitDiffHunk[],
  reverse: boolean,
) {
  const lines: PatchLine[] = [];
  for (let index = 0; index < source.length;) {
    if (source[index].type === ' ') {
      lines.push(source[index++]);
      modifiedLine++;
      continue;
    }
    const start = index;
    while (index < source.length && source[index].type !== ' ') {
      index++;
    }
    const block = source.slice(start, index);
    const deleted = block.filter((line) => line.type === '-');
    const added = block.filter((line) => line.type === '+');
    if (deleted.length === added.length) {
      // Keep unselected pairs in place instead of moving them before selected additions.
      deleted.forEach((line, offset) => lines.push(line, added[offset]));
    } else if (reverse && added.length) {
      const first = added.findIndex((_line, offset) => selected.some((range) =>
        modifiedLine + offset >= range.modifiedStart
        && modifiedLine + offset < range.modifiedStart + range.modifiedLines));
      if (first >= 0) {
        // Restore the old span at the selected new-side position when undoing a replacement.
        lines.push(...added.slice(0, first), ...deleted, ...added.slice(first));
      } else {
        lines.push(...block);
      }
    } else {
      lines.push(...block);
    }
    modifiedLine += added.length;
  }
  return lines;
}
