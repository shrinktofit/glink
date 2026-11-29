<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, ref, watch } from 'vue';
import { useReviewStore } from '../../review/review-store.js';
import type { ReviewComment } from '../../review/review-types.js';
import ReviewQuoteView from './review-quote.vue';

const { t } = useI18n();

const review = useReviewStore();
const showLast = ref(false);
const scope = computed(() => review.activeScope!);
const draft = computed(() => review.current);
const lastBatch = computed(() => draft.value?.lastBatch);
const comments = computed(() => showLast.value
  ? lastBatch.value?.comments ?? []
  : draft.value?.comments ?? []);
const groups = computed(() => {
  const result = new Map<string, {
    key: string;
    name: string;
    items: Array<{ comment: ReviewComment; index: number }>;
  }>();
  comments.value.forEach((comment, index) => {
    const source = comment.quote.source;
    const key = `${source.worktreePath}\n${source.path}`;
    if (!result.has(key)) {
      result.set(key, { key, name: `${source.projectName} / ${source.path}`, items: [] });
    }
    result.get(key)!.items.push({ comment, index: index + 1 });
  });
  return [...result.values()];
});

watch(() => draft.value?.composer?.quote, (quote) => {
  if (quote) {
    showLast.value = false;
  }
}, { immediate: true });
watch(() => review.activeScope?.id, () => {
  showLast.value = false;
});

function deliver() {
  if (review.mockDeliver(scope.value)) {
    showLast.value = true;
  }
}

function restore() {
  review.restoreLastBatch(scope.value);
  showLast.value = false;
}
</script>

<template>
  <aside
    class="review-panel workspace-theme ws-panel"
    :aria-label="t('review.panel')"
  >
    <header class="panel-header">
      <h2>{{ t('review.drafts') }} <span>{{ review.count }}</span></h2>
      <button
        class="ws-icon"
        :aria-label="t('review.closePanel')"
        @click="review.panelOpen = false"
      >
        ×
      </button>
    </header>
    <nav
      v-if="lastBatch"
      class="review-tabs"
      :aria-label="t('review.batches')"
    >
      <button
        :class="{ active: !showLast }"
        @click="showLast = false"
      >
        {{ t('review.currentDraft') }}
      </button>
      <button
        :class="{ active: showLast }"
        @click="showLast = true"
      >
        {{ t('review.lastDelivery') }}
      </button>
    </nav>
    <div
      v-if="showLast && lastBatch"
      class="delivery-status"
      role="status"
    >
      <strong>{{ t('review.deliveredCount', lastBatch.comments.length) }}</strong>
      <span>{{ t('review.consoleOutput') }}</span>
      <button
        class="ws-button"
        :disabled="!!review.count || !!draft?.composer || !!draft?.summary.trim()"
        @click="restore"
      >
        {{ t('review.editBatch') }}
      </button>
    </div>
    <div class="review-scroll">
      <div
        v-if="!comments.length && !draft?.composer && !showLast"
        class="review-empty"
        :aria-label="t('review.noComments')"
      >
        <svg
          viewBox="0 0 48 48"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M11 10h26v23H23l-10 7v-7h-2V10Z"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linejoin="round"
          />
          <path
            d="M18 18h13m-13 7h8"
            stroke="currentColor"
            stroke-width="1.4"
          />
        </svg>
      </div>
      <section
        v-for="group in groups"
        :key="group.key"
        class="comment-group"
      >
        <h3 :title="group.name">
          {{ group.name }}
        </h3>
        <article
          v-for="{ comment, index } in group.items"
          :key="comment.id"
          class="comment-card"
          :class="{ editing: draft?.composer?.commentId === comment.id && !showLast }"
        >
          <div class="card-heading">
            <span class="comment-number">#{{ index }}</span>
            <div
              v-if="!showLast"
              class="comment-actions"
            >
              <button
                class="ws-icon"
                :aria-label="t('review.editComment')"
                @click="review.editComment(scope, comment.id)"
              >
                {{ t('common.edit') }}
              </button>
              <button
                class="ws-icon"
                :aria-label="t('review.deleteComment')"
                @click="review.removeComment(scope, comment.id)"
              >
                {{ t('common.delete') }}
              </button>
            </div>
          </div>
          <review-quote-view
            :quote="comment.quote"
            :changed="review.quoteChanges[comment.id]"
            @locate="review.focusQuote(scope, comment.quote)"
          />
          <p class="comment-body">
            {{ comment.body }}
          </p>
        </article>
      </section>
      <section
        v-if="showLast && lastBatch?.summary"
        class="sent-summary"
      >
        <h3>{{ t('review.summary') }}</h3>
        <p>{{ lastBatch.summary }}</p>
      </section>
    </div>
    <footer
      v-if="!showLast"
      class="delivery-form"
    >
      <label>
        <span>{{ t('review.summary') }} <small>{{ t('common.optional') }}</small></span>
        <textarea
          :aria-label="t('review.summary')"
          rows="2"
          :value="draft?.summary ?? ''"
          @input="review.setSummary(scope, ($event.target as HTMLTextAreaElement).value)"
        />
      </label>
      <label>
        <span>{{ t('review.target') }} <small>{{ t('review.mockConnection') }}</small></span>
        <input
          :aria-label="t('review.targetThread')"
          :value="draft?.targetThreadId ?? 'demo-thread'"
          :placeholder="t('review.threadId')"
          @input="review.setTarget(scope, ($event.target as HTMLInputElement).value)"
        >
      </label>
      <p
        v-if="review.storageError"
        class="storage-error"
        role="alert"
      >
        {{ t('review.storageError') }}{{ review.storageError }}
      </p>
      <div class="delivery-actions">
        <span>{{ t('review.localDraft') }}</span>
        <button
          class="ws-button primary"
          :disabled="!review.count || (!!draft?.composer && !draft.composer.body.trim())
            || !(draft?.targetThreadId ?? 'demo-thread').trim()"
          @click="deliver"
        >
          {{ t('review.deliverCount', review.count) }}
        </button>
      </div>
    </footer>
    <footer
      v-else
      class="delivery-form"
    >
      <button
        class="ws-button primary"
        @click="showLast = false"
      >
        {{ t('review.keepAdding') }}
      </button>
    </footer>
  </aside>
</template>

<style scoped lang="less">
.review-panel {
  display: flex;
  flex-direction: column;
  flex: 0 0 clamp(24em, 29vw, 33em);
  width: clamp(24em, 29vw, 33em);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--ws-surface);
  border: 1px solid var(--ws-line);
  border-radius: 0.8em;
  box-shadow: -0.25em 0 1.5em #242a3406;
}
.panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 1em 1.1em;
}
h2 {
  font-size: 1.05em;
  font-weight: 600;
  display: flex;
  gap: 0.6em;
  align-items: center;
}
h2 span {
  font-size: 0.9em;
  color: var(--ws-blue);
  font-weight: 400;
}
.review-tabs {
  display: flex;
  padding: 0 1em;
  border-bottom: 1px solid var(--ws-line);
  gap: 1em;
}
.review-tabs button {
  padding: 0.55em 0;
  border-radius: 0;
  border-bottom: 2px solid transparent;
  color: var(--ws-muted);
}
.review-tabs .active {
  color: var(--ws-blue);
  border-color: var(--ws-blue);
}
.review-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 1em 1em;
}
.review-empty {
  color: var(--ws-muted);
  text-align: center;
  padding: 4em 0.5em;
}
.review-empty svg {
  width: 3.3em;
  height: 3.3em;
  color: var(--ws-blue);
  opacity: 0.6;
  margin-bottom: 1em;
}
.comment-group h3 {
  font-size: 0.9em;
  font-weight: 500;
  color: var(--ws-muted);
  padding: 0.8em 0 0.55em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.comment-card {
  border: 1px solid var(--ws-line);
  border-radius: 0.6em;
  padding: 0.6em 0.8em 0.8em;
  margin-bottom: 0.7em;
  background: var(--ws-surface);
}
.comment-card.editing { border-color: var(--ws-blue); }
.card-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.3em;
}
.comment-number { color: var(--ws-muted); font-size: 0.85em; }
.comment-actions {
  display: flex;
  gap: 0.35em;
  color: var(--ws-muted);
  font-size: 0.85em;
}
.comment-body {
  margin-top: 0.8em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.65;
}
.delivery-form {
  padding: 0.9em 1em;
  border-top: 1px solid var(--ws-line);
  background: var(--ws-side);
}
.delivery-form label {
  display: flex;
  flex-direction: column;
  gap: 0.45em;
  margin-bottom: 0.8em;
}
.delivery-form label > span {
  display: flex;
  gap: 0.6em;
  align-items: baseline;
  font-size: 0.9em;
}
small { color: var(--ws-muted); font-size: 0.9em; }
.delivery-form textarea { resize: vertical; min-height: 4.2em; max-height: 12em; }
.delivery-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1em;
}
.delivery-actions > span { color: var(--ws-muted); font-size: 0.85em; }
.delivery-status {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
  margin: 0.8em 1em;
  padding: 0.8em;
  border-radius: 0.5em;
  background: color-mix(in srgb, var(--ws-green) 7%, var(--ws-surface));
  color: var(--ws-green);
}
.delivery-status > span { font-size: 0.9em; }
.delivery-status button { align-self: flex-start; margin-top: 0.2em; }
.sent-summary { white-space: pre-wrap; padding: 0.5em; }
.sent-summary h3 { font-size: 0.9em; margin-bottom: 0.6em; }
.storage-error {
  color: var(--ws-red);
  font-size: 0.9em;
  margin-bottom: 0.8em;
  overflow-wrap: anywhere;
}
@media (max-width: 1000px) {
  .review-panel { flex-basis: 24em; width: 24em; }
}
</style>
