/*!
 * Selection intersection adapted from Microsoft VS Code's extensions/git/src/staging.ts.
 * https://github.com/microsoft/vscode/blob/main/extensions/git/src/staging.ts
 * Copyright (c) Microsoft Corporation. All rights reserved.
 *
 * MIT License
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

export interface DiffLineChange {
  originalStart: number;
  originalLines: number;
  modifiedStart: number;
  modifiedLines: number;
}

export interface DiffLineRange {
  startLineNumber: number;
  endLineNumber: number;
}

/** Intersect new-side selections with changes using VS Code's line-pairing rule. */
export function selectDiffLines(
  changes: readonly DiffLineChange[],
  selections: readonly DiffLineRange[],
): DiffLineChange[] {
  const ranges: DiffLineRange[] = [];
  for (const selection of [...selections].sort((a, b) => a.startLineNumber - b.startLineNumber)) {
    const last = ranges.at(-1);
    if (last && selection.startLineNumber <= last.endLineNumber + 1) {
      last.endLineNumber = Math.max(last.endLineNumber, selection.endLineNumber);
    } else {
      ranges.push({ ...selection });
    }
  }
  return changes.flatMap((change) => ranges.flatMap((range): DiffLineChange[] => {
    if (change.modifiedLines === 0) {
      // A deletion occupies the boundary between the preceding and following new-side lines.
      return range.startLineNumber <= change.modifiedStart + 1
        && range.endLineNumber >= Math.max(1, change.modifiedStart)
        ? [change]
        : [];
    }
    const start = Math.max(change.modifiedStart, range.startLineNumber);
    const end = Math.min(change.modifiedStart + change.modifiedLines - 1, range.endLineNumber);
    if (start > end) {
      return [];
    }
    const count = end - start + 1;
    const paired = change.originalLines === change.modifiedLines;
    return [{
      originalStart: paired
        ? change.originalStart + start - change.modifiedStart
        : change.originalStart,
      originalLines: paired ? count : change.originalLines,
      modifiedStart: start,
      modifiedLines: count,
    }];
  }));
}
