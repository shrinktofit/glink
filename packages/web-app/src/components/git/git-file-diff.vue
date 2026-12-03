<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, defineAsyncComponent, inject, ref, watch } from 'vue';
import {
  GitIndexAction,
  GitImageMediaType,
  type ChangesSnapshot,
  type FileDiffResponse,
  type GitLineRange,
} from '@glink/protocol/git';
import type { GitRepoService } from '../../git/git-repo-service.ts';
import { GitIndexScope, type GitIndexTarget } from '../../git/git-index-target.ts';
import { diffSelectionMatches, type DiffSelection } from '../../diff/diff-selection.js';
import { reviewScopeKeySymbol } from '../../review/review-scope.js';
import { useReviewStore } from '../../review/review-store.js';
import { reviewScopeKey, sameReviewSource, type ReviewSource } from '../../review/review-types.js';

const { t } = useI18n();

const props = defineProps<{
  path?: string;
  diff?: FileDiffResponse;
  error?: string;
  reviewSource?: ReviewSource;
  indexPath?: string;
  indexAction?: GitIndexAction;
  indexDisabled?: boolean;
  repo?: GitRepoService;
}>();
const emit = defineEmits<{
  close: [];
  changeIndex: [target: GitIndexTarget, action: GitIndexAction];
  conflictChanged: [snapshot: ChangesSnapshot];
}>();
const DiffView = defineAsyncComponent(() => import('../diff-view.vue'));
const GitConflictEditor = defineAsyncComponent(() => import('./git-conflict-editor.vue'));
const ImageDiffView = defineAsyncComponent(() => import('../image-diff-view.vue'));
const sourceView = ref(false);
const svgSource = computed(() => props.diff?.image
  && Object.values(props.diff.image).filter((image) => image !== undefined)
    .every((image) => image.mediaType === GitImageMediaType.svg));
watch([() => props.path, svgSource], () => {
  sourceView.value = false;
});
const scope = inject(reviewScopeKeySymbol, undefined);
const review = scope ? useReviewStore() : undefined;
const comments = computed(() => review?.current?.comments.filter((comment) =>
  props.reviewSource && sameReviewSource(comment.quote.source, props.reviewSource)) ?? []);
const annotations = computed(() => props.diff
  ? comments.value.filter((comment) =>
    diffSelectionMatches(comment.quote.selection, props.diff!.original, props.diff!.modified))
    .map((comment) => ({ id: comment.id, label: comment.body, selection: comment.quote.selection }))
  : []);
const requestedQuote = computed(() => {
  const request = review?.focusRequest;
  return scope && request?.scopeKey === reviewScopeKey(scope.value) && props.reviewSource
    && sameReviewSource(request.quote.source, props.reviewSource)
    ? request
    : undefined;
});
const quoteChanged = computed(() => props.diff && requestedQuote.value
  && !diffSelectionMatches(requestedQuote.value.quote.selection,
    props.diff.original,
    props.diff.modified));
const hunkAction = computed(() => props.indexPath && props.indexAction
  ? props.indexAction === GitIndexAction.stage ? t('git.stageHunk') : t('git.unstageHunk')
  : undefined);
const focusRequest = computed(() => props.diff && requestedQuote.value && !quoteChanged.value
  ? {
    id: requestedQuote.value.id,
    selection: requestedQuote.value.quote.selection,
  }
  : undefined);

watch([comments, () => props.diff], ([items, diff]) => {
  if (diff) {
    for (const comment of items) {
      review!.quoteChanges[comment.id] = !diffSelectionMatches(
        comment.quote.selection, diff.original, diff.modified,
      );
    }
  }
}, { immediate: true });

function commentSelection(selection: DiffSelection) {
  review!.beginComment(scope!.value, { source: props.reviewSource!, selection });
}

function openAnnotation(id: string) {
  review!.editComment(scope!.value, id);
}

function changeHunk(hunkIndex: number) {
  const patch = props.diff?.indexPatch;
  if (props.indexDisabled || props.error || !props.indexPath || !props.indexAction || !patch) {
    return;
  }
  emit('changeIndex', {
    scope: GitIndexScope.hunk,
    path: props.indexPath,
    fingerprint: patch.fingerprint,
    hunkIndex,
  }, props.indexAction);
}

function changeSelection(ranges: GitLineRange[]) {
  const patch = props.diff?.indexPatch;
  if (props.indexDisabled || props.error || !props.indexPath || !props.indexAction || !patch) {
    return;
  }
  emit('changeIndex', {
    scope: GitIndexScope.selection,
    path: props.indexPath,
    fingerprint: patch.fingerprint,
    ranges,
  }, props.indexAction);
}

function changeImageIndex() {
  if (props.indexPath && props.indexAction && !props.indexDisabled && !props.error) {
    emit('changeIndex', { scope: GitIndexScope.file, path: props.indexPath }, props.indexAction);
  }
}
</script>

<template>
  <section
    class="file-diff"
    :aria-label="t('git.fileDiff')"
  >
    <header v-if="path">
      <span :title="path">{{ path }}</span>
      <div
        v-if="svgSource"
        class="image-source-toggle"
      >
        <button
          :aria-label="t('imageDiff.image')"
          :aria-pressed="!sourceView"
          @click="sourceView = false"
        >
          {{ t('imageDiff.image') }}
        </button>
        <button
          :aria-label="t('imageDiff.source')"
          :aria-pressed="sourceView"
          @click="sourceView = true"
        >
          {{ t('imageDiff.source') }}
        </button>
      </div>
      <button
        v-if="diff?.image && indexPath && indexAction"
        class="image-index"
        :aria-label="t(indexAction === GitIndexAction.stage
          ? 'imageDiff.stage' : 'imageDiff.unstage')"
        :disabled="indexDisabled || !!error"
        @click="changeImageIndex"
      >
        {{ t(indexAction === GitIndexAction.stage ? 'git.stage' : 'git.unstage') }}
      </button>
      <button
        class="icon-button"
        :aria-label="t('git.closeDiff')"
        @click="emit('close')"
      >
        ×
      </button>
    </header>
    <p
      v-if="error"
      class="status error"
      role="alert"
    >
      {{ error }}
    </p>
    <p
      v-if="quoteChanged"
      class="quote-notice"
      role="status"
    >
      {{ t('git.quoteChanged') }}
    </p>
    <git-conflict-editor
      v-if="diff?.conflict && repo && path"
      :key="`${repo.repoPath}/${indexPath ?? path}`"
      :repo="repo"
      :path="indexPath ?? path"
      :conflict="diff.conflict"
      :disabled="indexDisabled"
      @changed="emit('conflictChanged', $event)"
    />
    <image-diff-view
      v-else-if="diff?.image && !sourceView"
      :key="path"
      :image="diff.image"
    />
    <diff-view
      v-else-if="diff && path"
      :original="diff.original"
      :modified="diff.modified"
      :commentable="!!scope && !!reviewSource"
      :annotations="annotations"
      :focus-request="focusRequest"
      :hunks="diff.indexPatch?.hunks"
      :changes="diff.indexPatch?.changes"
      :index-action="diff.indexPatch ? indexAction : undefined"
      :hunk-action="hunkAction"
      :hunk-action-disabled="indexDisabled || !!error"
      @apply-hunk="changeHunk"
      @apply-selection="changeSelection"
      @comment-selection="commentSelection"
      @open-annotation="openAnnotation"
    />
    <p
      v-else-if="path && !error"
      class="status"
      role="status"
    >
      {{ t('common.loading') }}
    </p>
  </section>
</template>

<style scoped lang="less">
.file-diff { display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--surface);
  }
header { display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  min-height: 1.8em;
  padding: 0 .75em;
  font-size: .8125rem;
  border-bottom: 1px solid var(--divider);
  }
header > span { flex: 1; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.image-source-toggle { display: flex; gap: 2px; margin: 0 8px; }
.image-source-toggle button, .image-index { padding: 2px 6px; border: 1px solid var(--divider);
  border-radius: 3px; font-size: .75rem; }
.image-source-toggle [aria-pressed='true'] { color: var(--accent); background: var(--selected); }
.image-index { margin-right: 8px; }
.image-index:disabled { opacity: .45; }
.diff-view { flex: 1; min-height: 0; }
.status { padding: 1em; font-size: .8125rem; color: var(--muted); }
.error { color: var(--error); white-space: pre-wrap; overflow: auto; }
.quote-notice { padding: 0.5em 0.8em; color: #a57218; background: #a5721810; font-size: 0.85em; }
</style>
