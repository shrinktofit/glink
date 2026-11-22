import { diffArrays } from 'diff';
import { z } from 'zod';

export enum DiffSide {
  original = 'original',
  modified = 'modified',
}

export const diffRangeSchema = z.object({
  startLineNumber: z.number().int().positive(),
  startColumn: z.number().int().positive(),
  endLineNumber: z.number().int().positive(),
  endColumn: z.number().int().positive(),
});
export type DiffRange = z.infer<typeof diffRangeSchema>;

const excerptSchema = z.object({
  startLineNumber: z.number().int().positive(),
  endLineNumber: z.number().int().positive(),
  text: z.string(),
});

export const diffSelectionSchema = z.object({
  side: z.enum(DiffSide),
  range: diffRangeSchema,
  text: z.string(),
  original: excerptSchema,
  modified: excerptSchema,
});
export type DiffSelection = z.infer<typeof diffSelectionSchema>;

export interface DiffAnnotation {
  id: string;
  label: string;
  selection: DiffSelection;
}

export interface DiffFocusRequest {
  id: string;
  selection: DiffSelection;
}

/** Capture selected text and its complete changed blocks, with three context lines. */
export function captureDiffSelection(
  original: string, modified: string, side: DiffSide, range: DiffRange,
): DiffSelection {
  const lines = {
    original: original.replaceAll('\r\n', '\n').split('\n'),
    modified: modified.replaceAll('\r\n', '\n').split('\n'),
  };
  const selected = lines[side].slice(range.startLineNumber - 1, range.endLineNumber);
  selected[selected.length - 1] = selected.at(-1)!.slice(0, range.endColumn - 1);
  selected[0] = selected[0].slice(range.startColumn - 1);
  const endLine = range.endColumn === 1 && range.endLineNumber > range.startLineNumber
    ? range.endLineNumber - 1
    : range.endLineNumber;
  const bounds = {
    original: { start: Infinity, end: 0 },
    modified: { start: Infinity, end: 0 },
  };
  const changes = diffArrays(lines.original, lines.modified);
  let originalLine = 1;
  let modifiedLine = 1;
  for (let index = 0; index < changes.length; index++) {
    const start = { original: originalLine, modified: modifiedLine };
    const change = changes[index];
    const changed = !!change.added || !!change.removed;
    if (changed) {
      while (index < changes.length && (changes[index].added || changes[index].removed)) {
        const chunk = changes[index];
        originalLine += chunk.removed ? chunk.value.length : 0;
        modifiedLine += chunk.added ? chunk.value.length : 0;
        index++;
      }
      index--;
    } else {
      originalLine += change.value.length;
      modifiedLine += change.value.length;
    }
    const end = { original: originalLine - 1, modified: modifiedLine - 1 };
    if (start[side] > endLine || end[side] < range.startLineNumber) {
      continue;
    }
    for (const current of [DiffSide.original, DiffSide.modified]) {
      const from = changed
        ? start[current]
        : start[current] + Math.max(0, range.startLineNumber - start[side]);
      const to = changed
        ? end[current]
        : start[current] + Math.min(end[side], endLine) - start[side];
      bounds[current].start = Math.min(bounds[current].start, from);
      bounds[current].end = Math.max(bounds[current].end, to);
    }
  }
  const excerpts = {} as Pick<DiffSelection, 'original' | 'modified'>;
  for (const current of [DiffSide.original, DiffSide.modified]) {
    const startLineNumber = Math.max(1, bounds[current].start - 3);
    const endLineNumber = Math.min(lines[current].length, bounds[current].end + 3);
    excerpts[current] = {
      startLineNumber,
      endLineNumber,
      text: lines[current].slice(startLineNumber - 1, endLineNumber).join('\n'),
    };
  }
  return {
    side,
    range: { ...range },
    text: selected.join('\n'),
    ...excerpts,
  };
}

export function diffSelectionMatches(
  selection: DiffSelection, original: string, modified: string,
) {
  return ([DiffSide.original, DiffSide.modified]).every((side) => {
    const excerpt = selection[side];
    const lines = (side === DiffSide.original ? original : modified)
      .replaceAll('\r\n', '\n').split('\n');
    return excerpt.endLineNumber <= lines.length
      && lines.slice(excerpt.startLineNumber - 1, excerpt.endLineNumber)
        .join('\n') === excerpt.text;
  });
}
