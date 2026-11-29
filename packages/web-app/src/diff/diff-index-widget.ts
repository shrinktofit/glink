import { editor, Range, type IDisposable } from 'monaco-editor/editor';
import { GitIndexAction, type GitDiffHunk, type GitLineRange } from '@glink/protocol/git';
import { selectDiffLines } from '@glink/utils/select-diff-lines';

interface HunkOutline {
  codeEditor: editor.IStandaloneCodeEditor;
  original: boolean;
  node: HTMLDivElement;
  widget: editor.IOverlayWidget;
  selection: editor.IEditorDecorationsCollection;
}

/** Render Git hunk boundaries without consuming code selections or comment gestures. */
export class DiffIndexWidget implements IDisposable {
  constructor(
    diffEditor: editor.IStandaloneDiffEditor,
    applyHunk: (hunkIndex: number) => void,
    applySelection: (ranges: GitLineRange[]) => void,
  ) {
    this._editor = diffEditor;
    for (const original of [true, false]) {
      const codeEditor = original ? diffEditor.getOriginalEditor() : diffEditor.getModifiedEditor();
      const node = document.createElement('div');
      node.className = 'diff-hunk-outline';
      node.hidden = true;
      const widget: editor.IOverlayWidget = {
        getId: () => `glink-hunk-${original ? 'original' : 'modified'}`,
        getDomNode: () => node,
        getPosition: () => null,
      };
      codeEditor.addOverlayWidget(widget);
      this._outlines.push({
        codeEditor,
        original,
        node,
        widget,
        selection: codeEditor.createDecorationsCollection(),
      });
      this._disposables.push(
        codeEditor.onMouseMove((event) => {
          const target = event.event.browserEvent.target;
          if (this._ranges.length || event.event.browserEvent.buttons !== 0
            || (target instanceof Node && this._button.contains(target))) {
            return;
          }
          const line = event.target.position?.lineNumber;
          if (line === undefined) {
            return;
          }
          const index = this._hunks.findIndex((hunk) => {
            const start = Math.max(1, original ? hunk.originalStart : hunk.modifiedStart);
            const lines = original ? hunk.originalLines : hunk.modifiedLines;
            return line >= start && line < start + Math.max(1, lines);
          });
          const selected = index < 0 ? undefined : index;
          if (this._selected !== selected) {
            this._selected = selected;
            this._layout();
          }
        }),
        codeEditor.onDidScrollChange(() => this._layout()),
        codeEditor.onDidLayoutChange(() => this._layout()),
        codeEditor.onDidChangeViewZones(() => this._layout()),
        codeEditor.onDidChangeModelContent(() => {
          this._ranges = [];
          this._selection = [];
          this._outlines.forEach((outline) => outline.selection.clear());
          this._layout();
        }),
        codeEditor.onDidFocusEditorText(() => {
          this._modifiedActive = !original;
          this._updateSelection();
        }),
      );
      if (!original) {
        node.append(this._button);
      }
    }
    this._disposables.push(
      diffEditor.onDidUpdateDiff(() => this._updateSelection()),
      diffEditor.getModifiedEditor().onDidChangeCursorSelection(() => this._updateSelection()),
    );
    this._selectionEnabled = diffEditor.getModifiedEditor()
      .createContextKey('glinkIndexSelectionEnabled', false);
    this._indexAction = diffEditor.getModifiedEditor()
      .createContextKey<GitIndexAction | undefined>('glinkIndexAction', undefined);
    for (const action of [GitIndexAction.stage, GitIndexAction.unstage]) {
      this._disposables.push(diffEditor.getModifiedEditor().addAction({
        id: `glink.${action}-selection`,
        label: action === GitIndexAction.stage ? '暂存所选行' : '取消暂存所选行',
        precondition: `glinkIndexSelectionEnabled && glinkIndexAction == ${action} && editorHasSelection`,
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 0,
        run: () => {
          if (!this._disabled && this._ranges.length) {
            applySelection(this._ranges);
          }
        },
      }));
    }
    this._button.className = 'diff-hunk-action';
    this._button.type = 'button';
    this._button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, { signal: this._events.signal });
    this._button.addEventListener('click', () => {
      if (this._button.disabled) {
        return;
      }
      if (this._ranges.length) {
        applySelection(this._ranges);
      } else if (this._selected !== undefined) {
        applyHunk(this._selected);
      }
    }, { signal: this._events.signal });
  }

  setState(
    hunks: readonly GitDiffHunk[],
    changes: readonly GitDiffHunk[],
    label: string | undefined,
    action: GitIndexAction | undefined,
    disabled: boolean,
  ) {
    if (this._hunks !== hunks) {
      this._selected = undefined;
      this._hunks = hunks;
    }
    this._changes = changes;
    this._label = label;
    this._selectionLabel = action
      ? action === GitIndexAction.stage ? '暂存所选行' : '取消暂存所选行'
      : undefined;
    this._indexAction.set(action);
    this._disabled = disabled;
    this._updateSelection();
  }

  dispose() {
    this._events.abort();
    this._disposables.forEach((disposable) => disposable.dispose());
    for (const outline of this._outlines) {
      outline.codeEditor.removeOverlayWidget(outline.widget);
      outline.selection.clear();
    }
  }

  private readonly _outlines: HunkOutline[] = [];
  private readonly _disposables: IDisposable[] = [];
  private readonly _events = new AbortController();
  private readonly _editor: editor.IStandaloneDiffEditor;
  private readonly _selectionEnabled: editor.IContextKey<boolean>;
  private readonly _indexAction: editor.IContextKey<GitIndexAction | undefined>;
  private readonly _button = document.createElement('button');
  private _hunks: readonly GitDiffHunk[] = [];
  private _selected?: number;
  private _changes: readonly GitDiffHunk[] = [];
  private _ranges: GitLineRange[] = [];
  private _selection: GitDiffHunk[] = [];
  private _label?: string;
  private _selectionLabel?: string;
  private _disabled = false;
  private _modifiedActive = true;

  private _updateSelection() {
    const selections = this._modifiedActive && this._selectionLabel
      ? (this._editor.getModifiedEditor().getSelections() ?? []).filter((range) => !range.isEmpty())
      : [];
    const ranges = selections.map((range) => ({
      startLineNumber: range.startLineNumber,
      // Monaco's whole-line selection ends at the next line's column 1, excluding that line.
      endLineNumber: range.endLineNumber
        - (range.endColumn === 1 && range.endLineNumber > range.startLineNumber ? 1 : 0),
    }));
    this._selection = selectDiffLines(this._changes, ranges);
    this._ranges = this._selection.length ? ranges : [];
    this._selectionEnabled.set(!!this._ranges.length && !this._disabled);
    for (const { codeEditor, original, selection } of this._outlines) {
      const model = codeEditor.getModel()!;
      selection.set(this._selection.flatMap((change): editor.IModelDeltaDecoration[] => {
        const count = original ? change.originalLines : change.modifiedLines;
        if (!count) {
          return [];
        }
        const start = Math.min(model.getLineCount(),
          original ? change.originalStart : change.modifiedStart);
        const end = Math.min(model.getLineCount(), start + count - 1);
        return [{
          range: new Range(start, 1, end, model.getLineMaxColumn(end)),
          options: {
            isWholeLine: true,
            className: 'diff-index-selection',
            marginClassName: 'diff-index-selection-gutter',
            lineNumberClassName: 'diff-index-selection-number',
            stickiness: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        }];
      }));
    }
    this._layout();
  }

  private _layout() {
    const hunk = this._selected === undefined ? undefined : this._hunks[this._selected];
    const ranges = this._selection.length ? this._selection : hunk ? [hunk] : [];
    this._button.textContent = (this._ranges.length ? this._selectionLabel : this._label) ?? '';
    this._button.disabled = this._disabled;
    if (!ranges.length || !this._button.textContent) {
      this._outlines.forEach((outline) => {
        outline.node.hidden = true;
      });
      return;
    }
    const bounds = this._outlines.flatMap(({ codeEditor, original }) => ranges.map((hunk) => {
      const model = codeEditor.getModel()!;
      const start = Math.min(model.getLineCount(),
        Math.max(1, original ? hunk.originalStart : hunk.modifiedStart));
      const count = original ? hunk.originalLines : hunk.modifiedLines;
      const end = Math.min(model.getLineCount(), start + Math.max(1, count) - 1);
      return {
        top: codeEditor.getTopForLineNumber(start) - codeEditor.getScrollTop(),
        bottom: codeEditor.getBottomForLineNumber(end) - codeEditor.getScrollTop(),
      };
    }));
    const top = Math.min(...bounds.map((bound) => bound.top));
    const bottom = Math.max(...bounds.map((bound) => bound.bottom));
    for (const { codeEditor, node } of this._outlines) {
      const layout = codeEditor.getLayoutInfo();
      node.classList.toggle('diff-hunk-outline--selection', !!this._ranges.length);
      node.hidden = bottom < 0 || top > layout.height || layout.contentWidth === 0;
      node.style.top = `${top}px`;
      node.style.height = `${Math.max(1, bottom - top)}px`;
      node.style.left = `${layout.contentLeft}px`;
      node.style.width = `${layout.width - layout.contentLeft - layout.verticalScrollbarWidth}px`;
    }
    this._button.style.top = `${Math.max(2, 2 - top)}px`;
  }
}
