import { describe, expect, it } from 'vitest';
import {
  captureDiffSelection,
  diffSelectionMatches,
  DiffSide,
} from '../src/diff/diff-selection.ts';

describe('Code snapshots captured from a diff selection', () => {
  it('captures the complete replacement on both sides and the exact selected text', () => {
    /// @case Select a word within a replacement that inserts an additional line.
    /// @expect Keep the precise selection and both complete changed blocks with nearby context.
    const original = 'start\nconst oldValue = 1;\nfinish';
    const modified = 'start\nconst nextValue = 2;\nuse(nextValue);\nfinish';
    const quote = captureDiffSelection(original, modified, DiffSide.modified, {
      startLineNumber: 2,
      startColumn: 7,
      endLineNumber: 2,
      endColumn: 16,
    });
    expect(quote.text).toBe('nextValue');
    expect(quote.original.text).toBe(original);
    expect(quote.modified.text).toBe(modified);
    expect(diffSelectionMatches(quote, original, modified)).toBe(true);
    expect(diffSelectionMatches(quote, original, modified.replace('= 2', '= 3'))).toBe(false);
  });

  it('maps an original-side deletion and a modified-side insertion to the other side', () => {
    /// @case Comment on deleted code, then separately on a newly inserted code block.
    /// @expect Keep the removed/added text and valid opposite-side context, including empty files.
    const original = 'before\nremoved();\nafter';
    const modified = 'before\nafter';
    const deleted = captureDiffSelection(original, modified, DiffSide.original, {
      startLineNumber: 2,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 1,
    });
    expect(deleted.text).toBe('removed();\n');
    expect(deleted.original.text).toBe(original);
    expect(deleted.modified.text).toBe(modified);

    const added = captureDiffSelection('', 'created();', DiffSide.modified, {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 11,
    });
    expect(added.text).toBe('created();');
    expect(added.original).toEqual({ startLineNumber: 1, endLineNumber: 1, text: '' });
    expect(diffSelectionMatches(added, '', 'created();')).toBe(true);
  });

  it('maps unchanged lines after earlier insertions and limits context', () => {
    /// @case Select two lines well after a diff earlier in the file, using Windows newlines.
    /// @expect Map the shifted original line numbers and include only three surrounding lines.
    const original = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
      .join('\r\n');
    const modified = `added A\r\nadded B\r\n${original}`;
    const quote = captureDiffSelection(original, modified, DiffSide.modified, {
      startLineNumber: 20,
      startColumn: 1,
      endLineNumber: 22,
      endColumn: 1,
    });
    expect(quote.text).toBe('line 18\nline 19\n');
    expect(quote.original.startLineNumber).toBe(15);
    expect(quote.original.endLineNumber).toBe(22);
    expect(quote.modified.startLineNumber).toBe(17);
    expect(quote.modified.endLineNumber).toBe(24);
    expect(quote.original.text).toBe(quote.modified.text);
    expect(diffSelectionMatches(quote, original, modified)).toBe(true);
  });

  it('captures an empty line as a line comment without losing its surrounding code', () => {
    /// @case Add an entire-line comment to a blank line, whose range has no selected characters.
    /// @expect Preserve the exact blank-line location and both snapshots as a valid quote.
    const original = 'before\n\nafter';
    const modified = 'before\n\nchanged';
    const quote = captureDiffSelection(original, modified, DiffSide.modified, {
      startLineNumber: 2,
      startColumn: 1,
      endLineNumber: 2,
      endColumn: 1,
    });
    expect(quote.text).toBe('');
    expect(quote.range.startLineNumber).toBe(2);
    expect(quote.original.text).toBe(original);
    expect(quote.modified.text).toBe(modified);
    expect(diffSelectionMatches(quote, original, modified)).toBe(true);
  });
});
