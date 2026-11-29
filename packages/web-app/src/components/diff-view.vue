<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, onBeforeUnmount, onMounted, onWatcherCleanup, useTemplateRef, watch } from 'vue';
import { diffLines } from 'diff';
import { editor, KeyCode, KeyMod, Range, type IDisposable } from 'monaco-editor/editor';
import 'monaco-editor/features/diffEditor/register';
import '../monaco-setup.js';
import { DiffLineCommentWidget } from '../diff/diff-line-comment-widget.js';
import { DiffIndexWidget } from '../diff/diff-index-widget.ts';
import { GitIndexAction, type GitDiffHunk, type GitLineRange } from '@glink/protocol/git';
import {
  captureDiffSelection,
  DiffSide,
  type DiffAnnotation,
  type DiffFocusRequest,
  type DiffSelection,
} from '../diff/diff-selection.js';

const { t } = useI18n();

const props = withDefaults(defineProps<{
  original: string;
  modified: string;
  language?: string;
  commentable?: boolean;
  annotations?: DiffAnnotation[];
  focusRequest?: DiffFocusRequest;
  hunks?: GitDiffHunk[];
  changes?: GitDiffHunk[];
  indexAction?: GitIndexAction;
  hunkAction?: string;
  hunkActionDisabled?: boolean;
}>(), {
  language: 'plaintext',
  annotations: () => [],
  focusRequest: undefined,
  hunks: () => [],
  changes: () => [],
  indexAction: undefined,
  hunkAction: undefined,
});
const emit = defineEmits<{
  commentSelection: [selection: DiffSelection];
  openAnnotation: [id: string];
  applyHunk: [hunkIndex: number];
  applySelection: [ranges: GitLineRange[]];
}>();
const selectionLabel = computed(() => props.indexAction
  ? t(props.indexAction === GitIndexAction.stage ? 'git.stageSelection' : 'git.unstageSelection')
  : undefined);
const container = useTemplateRef<HTMLDivElement>('container');
let diffEditor: editor.IStandaloneDiffEditor | undefined;
let diffModel: editor.IDiffEditorViewModel | undefined;
let originalModel: editor.ITextModel | undefined;
let modifiedModel: editor.ITextModel | undefined;
const disposables: IDisposable[] = [];
const events = new AbortController();

onMounted(() => {
  diffEditor = editor.createDiffEditor(container.value!, {
    theme: 'vs',
    automaticLayout: true,
    readOnly: true,
    originalEditable: false,
    ignoreTrimWhitespace: false,
    renderSideBySide: true,
    useInlineViewWhenSpaceIsLimited: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: true,
    hideUnchangedRegions: { enabled: true },
    fontSize: 12,
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
    renderOverviewRuler: false,
    padding: { top: 12 },
  });
  originalModel = editor.createModel(props.original, props.language);
  modifiedModel = editor.createModel(props.modified, props.language);
  diffModel = diffEditor.createViewModel({ original: originalModel, modified: modifiedModel });
  diffEditor.setModel(diffModel);
  const indexWidget = new DiffIndexWidget(
    diffEditor,
    (index) => emit('applyHunk', index),
    (ranges) => emit('applySelection', ranges),
  );
  disposables.push(indexWidget);
  watch([
    () => props.hunks,
    () => props.changes,
    () => props.hunkAction,
    selectionLabel,
    () => props.hunkActionDisabled,
  ], () => {
    indexWidget.setState(
      props.hunks,
      props.changes,
      props.hunkAction,
      selectionLabel.value,
      props.hunkActionDisabled,
    );
  }, { immediate: true });
  for (const side of [DiffSide.original, DiffSide.modified]) {
    const codeEditor = side === DiffSide.original
      ? diffEditor.getOriginalEditor()
      : diffEditor.getModifiedEditor();
    attachComments(codeEditor, side);
  }
  watch(() => props.focusRequest?.id, async () => {
    const request = props.focusRequest;
    if (request) {
      const focus = new AbortController();
      onWatcherCleanup(() => focus.abort());
      await diffModel!.waitForDiff();
      if (focus.signal.aborted) {
        return;
      }
      const codeEditor = request.selection.side === DiffSide.original
        ? diffEditor!.getOriginalEditor()
        : diffEditor!.getModifiedEditor();
      codeEditor.setSelection(request.selection.range);
      codeEditor.revealRangeInCenter(request.selection.range);
      codeEditor.focus();
    }
  }, { immediate: true, flush: 'post' });
});

function attachComments(codeEditor: editor.IStandaloneCodeEditor, side: DiffSide) {
  const button = document.createElement('button');
  button.className = 'diff-comment-action';
  const widget: editor.IContentWidget = {
    getId: () => `glink-comment-${side}`,
    getDomNode: () => button,
    suppressMouseDown: true,
    getPosition: () => {
      const selection = codeEditor.getSelection();
      return props.commentable && !lineWidget.hasLineSelection
        && codeEditor.hasWidgetFocus() && selection && !selection.isEmpty()
        ? {
          position: selection.getEndPosition(),
          preference: [
            editor.ContentWidgetPositionPreference.BELOW,
            editor.ContentWidgetPositionPreference.ABOVE,
          ],
        }
        : null;
    },
  };

  function comment() {
    const selection = codeEditor.getSelection();
    if (props.commentable && selection && !selection.isEmpty()) {
      addComment(selection);
    }
  }

  function addComment(range: Range) {
    emit('commentSelection', captureDiffSelection(
      originalModel!.getValue(), modifiedModel!.getValue(), side, range,
    ));
  }

  const lineWidget = new DiffLineCommentWidget(
    codeEditor,
    addComment,
    (line) => t('review.addLine', { line }),
  );
  watch(() => t('review.addComment'), (label) => {
    button.textContent = `+ ${label}`;
    button.setAttribute('aria-label', t('review.commentSelection'));
    lineWidget.setTitle(t('review.addLineComment'));
    const action = codeEditor.addAction({
      id: `glink.add-comment.${side}`,
      label,
      precondition: 'glinkCommentsEnabled && editorHasSelection',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1,
      keybindings: [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyM],
      run: comment,
    });
    onWatcherCleanup(() => action.dispose());
  }, { immediate: true });
  codeEditor.addContentWidget(widget);
  button.addEventListener('click', comment, { signal: events.signal });
  const enabled = codeEditor.createContextKey('glinkCommentsEnabled', props.commentable);
  const decorations = codeEditor.createDecorationsCollection();
  watch([() => props.commentable, () => props.indexAction], ([value, indexAction]) => {
    enabled.set(value);
    codeEditor.updateOptions({ glyphMargin: value });
    lineWidget.setEnabled(value, !indexAction);
    codeEditor.layoutContentWidget(widget);
  }, { immediate: true });
  watch(() => props.annotations, (annotations) => {
    decorations.set(annotations.filter((annotation) => annotation.selection.side === side)
      .flatMap((annotation): editor.IModelDeltaDecoration[] => [
        {
          range: annotation.selection.range,
          options: {
            className: 'diff-comment-range',
            stickiness: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        },
        {
          range: new Range(
            annotation.selection.range.startLineNumber,
            1,
            annotation.selection.range.startLineNumber,
            1,
          ),
          options: {
            glyphMarginClassName: 'diff-comment-glyph',
            glyphMarginHoverMessage: { value: annotation.label },
          },
        },
      ]));
  }, { immediate: true });
  disposables.push(
    lineWidget,
    codeEditor.onDidFocusEditorWidget(() => {
      codeEditor.layoutContentWidget(widget);
    }),
    codeEditor.onDidBlurEditorWidget(() => {
      codeEditor.layoutContentWidget(widget);
    }),
    codeEditor.onDidChangeCursorSelection(() => {
      codeEditor.layoutContentWidget(widget);
    }),
    codeEditor.onMouseDown((event) => {
      if (event.target.type === editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
        const annotation = props.annotations.find((item) => item.selection.side === side
          && item.selection.range.startLineNumber === event.target.position?.lineNumber);
        if (annotation) {
          emit('openAnnotation', annotation.id);
        }
      }
    }),
  );
}

function updateText(model: editor.ITextModel, text: string) {
  const current = model.getValue();
  if (current === text) {
    return;
  }
  const changes = diffLines(current, text);
  const edits: editor.IIdentifiedSingleEditOperation[] = [];
  let offset = 0;
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index];
    if (!change.added && !change.removed) {
      offset += change.value.length;
      continue;
    }
    const start = model.getPositionAt(offset);
    let replacement = '';
    while (index < changes.length && (changes[index].added || changes[index].removed)) {
      if (changes[index].removed) {
        offset += changes[index].value.length;
      } else {
        replacement += changes[index].value;
      }
      index++;
    }
    index--;
    edits.push({
      range: Range.fromPositions(start, model.getPositionAt(offset)),
      text: replacement,
    });
  }
  // Preserve decorations so Monaco can track expanded regions and cursors across edits.
  model.applyEdits(edits);
}

watch([() => props.original, () => props.modified], ([original, modified]) => {
  if (originalModel && modifiedModel) {
    updateText(originalModel, original);
    updateText(modifiedModel, modified);
  }
});
watch(() => props.language, (language) => {
  if (originalModel && modifiedModel) {
    editor.setModelLanguage(originalModel, language);
    editor.setModelLanguage(modifiedModel, language);
  }
});

onBeforeUnmount(() => {
  events.abort();
  disposables.forEach((disposable) => disposable.dispose());
  diffEditor?.dispose();
  diffModel?.dispose();
  originalModel?.dispose();
  modifiedModel?.dispose();
});
</script>

<template>
  <div
    ref="container"
    class="diff-view"
    :aria-label="t('git.fileDiff')"
  />
</template>

<style scoped lang="less">
.diff-view { width: 100%; height: 100%; min-height: 0; }
.diff-view :deep(.diff-hunk-outline) {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid #528de5;
  pointer-events: none;
  z-index: 4;
}
.diff-view :deep(.diff-hunk-outline[hidden]) { display: none; }
.diff-view :deep(.diff-hunk-outline--selection) { border-color: transparent; }
.diff-view :deep(.monaco-editor .diff-index-selection),
.diff-view :deep(.monaco-editor .diff-index-selection-gutter) { background: #dbeafe; }
.diff-view :deep(.monaco-editor .diff-index-selection-number) { color: #1d4ed8; font-weight: 600; }
.diff-view :deep(.diff-hunk-action) {
  position: absolute;
  right: 6px;
  padding: 2px 8px;
  border: 1px solid var(--divider);
  border-radius: 3px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 1px 3px #242a3420;
  font: 12px/1.4 var(--font-sans);
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
}
.diff-view :deep(.diff-hunk-action:hover) { background: #edf2fb; }
.diff-view :deep(.diff-hunk-action:disabled) { opacity: 0.5; cursor: wait; }
.diff-view :deep(.diff-hunk-action:focus-visible) { outline: 2px solid #3467bd; }
.diff-view :deep(.diff-comment-action) {
  background: #fff;
  border: 1px solid #c9d7ec;
  border-radius: 0.45em;
  color: #3467bd;
  padding: 0.35em 0.7em;
  font: 12px/1.4 var(--font-sans);
  cursor: pointer;
  box-shadow: 0 0.2em 0.7em #242a3420;
  white-space: nowrap;
  min-width: max-content;
}
.diff-view :deep(.diff-comment-action:hover) { background: #edf2fb; }
.diff-view :deep(.diff-line-comment) {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 0.2em;
  background: #00a9f4;
  color: #fff;
  cursor: pointer;
  z-index: 5;
}
.diff-view :deep(.diff-line-comment svg) {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.diff-view :deep(.diff-line-comment[hidden]) { display: none; }
.diff-view :deep(.diff-line-comment:hover) { background: #0093db; }
.diff-view :deep(.diff-line-comment:focus-visible) { outline: 2px solid #3467bd; }
.diff-view :deep(.monaco-editor .diff-line-selection),
.diff-view :deep(.monaco-editor .diff-line-selection-gutter) { background: #dbeafe; }
.diff-view :deep(.monaco-editor .diff-line-selection-number) {
  color: #1d4ed8;
  font-weight: 600;
}
.diff-view :deep(.monaco-editor .diff-line-selection-text) { color: #1e3a8a; }
.diff-view :deep(.diff-comment-range) { background: #3467bd18; }
.diff-view :deep(.diff-comment-glyph) {
  cursor: pointer;
  display: grid;
  place-items: center;
  &::after {
    content: '';
    display: block;
    width: 0.65em;
    height: 0.6em;
    border: 1.5px solid #3467bd;
    border-radius: 0.2em 0.2em 0.2em 0;
  }
}
</style>
