import { editor, Range, type IDisposable } from 'monaco-editor/editor';

/** A line-level comment action in the space between the line numbers and code. */
export class DiffLineCommentWidget implements editor.IOverlayWidget, IDisposable {
  constructor(
    codeEditor: editor.IStandaloneCodeEditor,
    comment: (range: Range) => void,
    lineLabel: (line: number) => string,
  ) {
    this._editor = codeEditor;
    this._comment = comment;
    this._lineLabel = lineLabel;
    this._host = codeEditor.getDomNode()!;
    this._selection = codeEditor.createDecorationsCollection();
    this._decorationsWidth = codeEditor.getOption(editor.EditorOption.lineDecorationsWidth);
    this._button.className = 'diff-line-comment';
    this._button.type = 'button';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M8 3v10M3 8h10');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    icon.append(path);
    this._button.append(icon);
    this._button.hidden = true;
    this._button.addEventListener('click', (event) => {
      // Pointer gestures finish on pointerup; retain keyboard and assistive activation.
      if (event.detail === 0 && this._enabled && this._line !== undefined) {
        const range = this._selectLines(this._line, this._line);
        comment(range);
        this._hide();
      }
    }, { signal: this._events.signal });
    const pointerEvents = { capture: true, signal: this._events.signal };
    this._host.addEventListener(
      'pointerdown', (event) => this._startSelection(event), pointerEvents,
    );
    this._host.addEventListener(
      'pointermove', (event) => this._moveSelection(event), pointerEvents,
    );
    this._host.addEventListener(
      'pointerup', (event) => this._finishSelection(event), pointerEvents,
    );
    this._host.addEventListener('pointercancel', () => this._cancelSelection(), pointerEvents);
    this._host.addEventListener('lostpointercapture', () => {
      if (this._drag) {
        this._cancelSelection();
      }
    }, pointerEvents);
    this._host.addEventListener('keydown', (event) => {
      if (this._drag && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this._cancelSelection();
      }
    }, pointerEvents);
    codeEditor.addOverlayWidget(this);
    this._listeners = [
      codeEditor.onMouseMove((event) => {
        if (!this._enabled || this._drag || this._button.contains(event.target.element)) {
          return;
        }
        const target = event.target;
        let line: number | undefined;
        switch (target.type) {
        case editor.MouseTargetType.CONTENT_TEXT:
          line = target.position.lineNumber;
          break;
        case editor.MouseTargetType.CONTENT_EMPTY:
        case editor.MouseTargetType.GUTTER_LINE_NUMBERS:
        case editor.MouseTargetType.GUTTER_LINE_DECORATIONS:
        case editor.MouseTargetType.GUTTER_GLYPH_MARGIN:
          if (!target.detail.isAfterLines) {
            line = target.position.lineNumber;
          }
          break;
        }
        if (line !== this._line) {
          this._line = line;
          codeEditor.layoutOverlayWidget(this);
        }
      }),
      codeEditor.onMouseLeave(() => this._hide()),
      codeEditor.onDidScrollChange(() => this._hide()),
      codeEditor.onDidChangeModel(() => {
        this._cancelSelection();
        this._hide();
      }),
      codeEditor.onDidChangeModelContent(() => {
        if (this._drag) {
          this._cancelSelection();
        }
        this._hide();
      }),
      codeEditor.onDidChangeCursorSelection((event) => {
        if (event.source !== 'glink-line-comment') {
          this._selection.clear();
        }
      }),
      codeEditor.onDidLayoutChange(() => codeEditor.layoutOverlayWidget(this)),
    ];
  }

  get hasLineSelection() {
    return this._selection.length > 0;
  }

  setTitle(title: string) {
    this._button.title = title;
    this._editor.layoutOverlayWidget(this);
  }

  setEnabled(enabled: boolean, commentOnLineNumbers = true) {
    this._enabled = enabled;
    this._commentOnLineNumbers = commentOnLineNumbers;
    this._button.disabled = !enabled;
    this._editor.updateOptions({
      lineDecorationsWidth: enabled
        ? Math.max(this._decorationsWidth, this._editor.getOption(editor.EditorOption.lineHeight))
        : this._decorationsWidth,
    });
    if (!enabled) {
      this._cancelSelection();
      this._hide();
    }
  }

  getId() {
    return 'glink-line-comment';
  }

  getDomNode() {
    return this._button;
  }

  getPosition(): editor.IOverlayWidgetPosition | null {
    const position = this._enabled && this._line !== undefined
      ? this._editor.getScrolledVisiblePosition({ lineNumber: this._line, column: 1 })
      : undefined;
    const layout = this._editor.getLayoutInfo();
    if (!position || position.top < 0 || position.top + position.height > layout.height) {
      this._button.hidden = true;
      return null;
    }
    this._button.hidden = false;
    this._button.style.width = `${position.height}px`;
    this._button.style.height = `${position.height}px`;
    this._button.setAttribute('aria-label', this._lineLabel(this._line!));
    return {
      preference: {
        top: position.top,
        left: layout.decorationsLeft + (layout.decorationsWidth - position.height) / 2,
      },
    };
  }

  dispose() {
    this._cancelSelection();
    this._events.abort();
    this._listeners.forEach((listener) => listener.dispose());
    this._editor.removeOverlayWidget(this);
    this._editor.updateOptions({ lineDecorationsWidth: this._decorationsWidth });
  }

  private readonly _editor: editor.IStandaloneCodeEditor;
  private readonly _comment: (range: Range) => void;
  private readonly _lineLabel: (line: number) => string;
  private readonly _host: HTMLElement;
  private readonly _selection: editor.IEditorDecorationsCollection;
  private readonly _decorationsWidth: number;
  private readonly _button = document.createElement('button');
  private readonly _events = new AbortController();
  private readonly _listeners: IDisposable[];
  private _enabled = false;
  private _commentOnLineNumbers = true;
  private _line?: number;
  private _drag?: { pointerId: number; anchorLine: number; line: number };

  private _startSelection(event: PointerEvent) {
    if (!this._enabled || this._drag || event.button !== 0) {
      return;
    }
    const target = this._editor.getTargetAtClientPoint(event.clientX, event.clientY);
    const onButton = this._button.contains(event.target as Node);
    if (!onButton && (!this._commentOnLineNumbers
      || target?.type !== editor.MouseTargetType.GUTTER_LINE_NUMBERS)) {
      return;
    }
    const line = onButton ? this._line : target?.position?.lineNumber;
    if (line === undefined) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this._editor.focus();
    this._drag = { pointerId: event.pointerId, anchorLine: line, line };
    this._selectLines(line, line);
    // Capture on the editor so releasing over line numbers or code still finishes the gesture.
    this._host.setPointerCapture(event.pointerId);
    this._hide();
  }

  private _moveSelection(event: PointerEvent) {
    const drag = this._drag;
    if (event.pointerId !== drag?.pointerId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const line = this._lineAtClientY(event.clientY);
    if (line !== undefined && line !== drag.line) {
      drag.line = line;
      this._selectLines(drag.anchorLine, line);
    }
  }

  private _finishSelection(event: PointerEvent) {
    const drag = this._drag;
    if (event.pointerId !== drag?.pointerId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const line = this._lineAtClientY(event.clientY) ?? drag.line;
    const range = this._selectLines(drag.anchorLine, line);
    this._drag = undefined;
    this._host.releasePointerCapture(event.pointerId);
    this._hide();
    this._comment(range);
  }

  private _lineAtClientY(clientY: number) {
    // Hit-test inside the code viewport; overlays in the gutter have no model position.
    const left = this._host.getBoundingClientRect().left + this._editor.getLayoutInfo().contentLeft;
    const target = this._editor.getTargetAtClientPoint(left + 1, clientY);
    return target?.position?.lineNumber;
  }

  private _selectLines(anchorLine: number, line: number) {
    const first = Math.min(anchorLine, line);
    const last = Math.max(anchorLine, line);
    const range = new Range(first, 1, last, this._editor.getModel()!.getLineMaxColumn(last));
    this._selection.set([{
      range,
      options: {
        isWholeLine: true,
        className: 'diff-line-selection',
        marginClassName: 'diff-line-selection-gutter',
        lineNumberClassName: 'diff-line-selection-number',
        inlineClassName: 'diff-line-selection-text',
        stickiness: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    }]);
    this._editor.setSelection(range, 'glink-line-comment');
    return range;
  }

  private _cancelSelection() {
    const drag = this._drag;
    this._drag = undefined;
    if (drag && this._host.hasPointerCapture(drag.pointerId)) {
      this._host.releasePointerCapture(drag.pointerId);
    }
    this._selection.clear();
    if (drag) {
      this._editor.setPosition({ lineNumber: drag.anchorLine, column: 1 }, 'glink-line-comment');
    }
  }

  private _hide() {
    this._line = undefined;
    this._button.hidden = true;
  }
}
