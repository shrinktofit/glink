<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useReviewStore } from '../../review/review-store.js';

const { t } = useI18n();
const review = useReviewStore();
</script>

<template>
  <button
    v-if="review.activeScope"
    class="review-launcher"
    :aria-label="t('review.drafts')"
    :aria-expanded="review.panelOpen"
    :class="{ active: review.panelOpen }"
    @click="review.panelOpen = !review.panelOpen"
  >
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 3.5h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4.5 3v-3A2 2 0 0 1 3 11.6V5.5a2 2 0 0 1 2-2Z"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linejoin="round"
      />
      <path
        d="M6.5 7h7m-7 3h4"
        stroke="currentColor"
        stroke-width="1.2"
      />
    </svg>
    {{ t('review.drafts') }} <span class="count">{{ review.count }}</span>
  </button>
</template>

<style scoped lang="less">
.review-launcher {
  display: flex;
  align-items: center;
  gap: 0.55em;
  margin-left: auto;
  padding: 0.4em 0.7em;
  border: 1px solid var(--ws-line);
  color: var(--ws-muted);
}
svg { width: 1.2em; height: 1.2em; }
.active, .review-launcher:hover { color: var(--ws-blue); background: var(--ws-active); }
.count {
  min-width: 1.3em;
  font-variant-numeric: tabular-nums;
  text-align: center;
  color: var(--ws-text);
}
</style>
