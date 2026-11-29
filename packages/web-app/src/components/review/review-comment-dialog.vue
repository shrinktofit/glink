<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, onBeforeUnmount, onMounted, useTemplateRef } from 'vue';
import { useReviewStore } from '../../review/review-store.js';
import ReviewQuoteView from './review-quote.vue';

const { t } = useI18n();

const review = useReviewStore();
const scope = computed(() => review.activeScope!);
const composer = computed(() => review.current!.composer!);
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const textarea = useTemplateRef<HTMLTextAreaElement>('comment-input');

onMounted(() => {
  dialog.value!.showModal();
  textarea.value!.focus();
});
onBeforeUnmount(() => dialog.value!.close());
</script>

<template>
  <div class="review-comment-overlay workspace-theme">
    <dialog
      ref="dialog"
      class="review-comment-dialog"
      aria-labelledby="review-comment-title"
      @cancel.prevent="review.cancelComment(scope)"
    >
      <form @submit.prevent="review.finishComment(scope)">
        <header>
          <h2 id="review-comment-title">
            {{ composer.commentId ? t('review.editComment') : t('review.addComment') }}
          </h2>
          <button
            type="button"
            class="ws-icon"
            :aria-label="t('review.cancelComment')"
            @click="review.cancelComment(scope)"
          >
            ×
          </button>
        </header>
        <div class="composer-body">
          <review-quote-view
            :quote="composer.quote"
            :changed="composer.commentId ? review.quoteChanges[composer.commentId] : undefined"
            @locate="review.focusQuote(scope, composer.quote)"
          />
          <textarea
            ref="comment-input"
            :aria-label="t('review.commentBody')"
            rows="5"
            :value="composer.body"
            @input="review.setCommentBody(scope, ($event.target as HTMLTextAreaElement).value)"
            @keydown.ctrl.enter.prevent="review.finishComment(scope)"
            @keydown.meta.enter.prevent="review.finishComment(scope)"
          />
          <p
            v-if="review.storageError"
            class="ws-error"
            role="alert"
          >
            {{ t('review.storageError') }}{{ review.storageError }}
          </p>
        </div>
        <footer class="ws-actions">
          <span class="keyboard-hint">{{ t('review.saveShortcut') }}</span>
          <button
            type="button"
            class="ws-button"
            @click="review.cancelComment(scope)"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="ws-button primary"
            :disabled="!composer.body.trim()"
          >
            {{ t('review.saveComment') }}
          </button>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style scoped lang="less">
.review-comment-overlay { display: contents; }
.review-comment-dialog {
  width: 40em;
  max-height: calc(100dvh - 3em);
  padding: 0;
  overflow: hidden;
}
form {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 3em);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1em;
  padding: 0.85em 1.1em;
  border-bottom: 1px solid var(--ws-line);
}
h2 { font-size: 1.05em; font-weight: 600; }
.composer-body {
  padding: 1em 1.1em;
  overflow: auto;
  min-height: 0;
}
textarea {
  display: block;
  width: 100%;
  margin-top: 0.9em;
  min-height: 7em;
  max-height: 35dvh;
  resize: vertical;
  line-height: 1.65;
}
footer {
  flex-shrink: 0;
  padding: 0.8em 1.1em;
  border-top: 1px solid var(--ws-line);
}
.keyboard-hint { margin-right: auto; font-size: 0.85em; color: var(--ws-muted); }
@media (max-width: 500px) {
  .keyboard-hint { display: none; }
}
</style>
