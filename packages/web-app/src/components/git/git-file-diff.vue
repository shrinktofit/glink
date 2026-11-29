<script setup lang="ts">
import { computed, defineAsyncComponent, inject, watch } from 'vue';
import type { FileDiffResponse } from '@glink/protocol/git';
import { diffSelectionMatches, type DiffSelection } from '../../diff/diff-selection.js';
import { reviewScopeKeySymbol } from '../../review/review-scope.js';
import { useReviewStore } from '../../review/review-store.js';
import { reviewScopeKey, sameReviewSource, type ReviewSource } from '../../review/review-types.js';

const props = defineProps<{
  path?: string;
  diff?: FileDiffResponse;
  error?: string;
  reviewSource?: ReviewSource;
}>();
const emit = defineEmits<{ close: [] }>();
const DiffView = defineAsyncComponent(() => import('../diff-view.vue'));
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
</script>

<template>
  <section
    class="file-diff"
    aria-label="File diff"
  >
    <header v-if="path">
      <span :title="path">{{ path }}</span>
      <button
        class="icon-button"
        aria-label="Close diff"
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
      引用内容已变化，请在评论中查看保存的代码快照。
    </p>
    <diff-view
      v-if="diff && path"
      :original="diff.original"
      :modified="diff.modified"
      :commentable="!!scope && !!reviewSource"
      :annotations="annotations"
      :focus-request="focusRequest"
      @comment-selection="commentSelection"
      @open-annotation="openAnnotation"
    />
    <p
      v-else-if="path && !error"
      class="status"
      role="status"
    >
      Loading…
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
header span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.diff-view { flex: 1; min-height: 0; }
.status { padding: 1em; font-size: .8125rem; color: var(--muted); }
.error { color: var(--error); white-space: pre-wrap; overflow: auto; }
.quote-notice { padding: 0.5em 0.8em; color: #a57218; background: #a5721810; font-size: 0.85em; }
</style>
