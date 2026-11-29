<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { DiffSide } from '../../diff/diff-selection.js';
import type { ReviewQuote } from '../../review/review-types.js';

const { t } = useI18n();

defineProps<{ quote: ReviewQuote; changed?: boolean }>();
const emit = defineEmits<{ locate: [] }>();
</script>

<template>
  <div class="quote">
    <button
      type="button"
      class="quote-location"
      :title="`${quote.source.worktreePath}/${quote.source.path}`"
      :aria-label="t('review.locateCode')"
      @click="emit('locate')"
    >
      <span class="project">{{ quote.source.projectName }}</span>
      <strong>{{ quote.source.path }}</strong>
      <span class="range">
        {{ quote.selection.side === DiffSide.original
          ? t('review.original') : t('review.modified') }}
        L{{ quote.selection.range.startLineNumber }}–{{ quote.selection.range.endLineNumber }}
      </span>
    </button>
    <div class="quote-meta">
      <span>{{ t(`git.${quote.source.comparison}`) }}</span>
      <code v-if="quote.source.commit">{{ quote.source.commit.slice(0, 8) }}</code>
      <span
        v-if="changed"
        class="changed"
      >{{ t('review.quoteChanged') }}</span>
    </div>
    <details>
      <summary>{{ t('review.viewSnapshot') }}</summary>
      <div class="snapshot selected">
        <span>{{ t('review.selectedContent') }}</span>
        <pre>{{ quote.selection.text }}</pre>
      </div>
      <div class="snapshot original">
        <span>{{ t('review.originalLine', {
          line: quote.selection.original.startLineNumber,
        }) }}</span>
        <pre>{{ quote.selection.original.text }}</pre>
      </div>
      <div class="snapshot modified">
        <span>{{ t('review.modifiedLine', {
          line: quote.selection.modified.startLineNumber,
        }) }}</span>
        <pre>{{ quote.selection.modified.text }}</pre>
      </div>
    </details>
  </div>
</template>

<style scoped lang="less">
.quote { min-width: 0; }
.quote-location {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.25em 0.55em;
  width: 100%;
  padding: 0.2em 0;
  text-align: left;
}
.project, .range, .quote-meta { color: var(--ws-muted); font-size: 0.9em; }
.quote-location strong { color: var(--ws-blue); overflow-wrap: anywhere; font-weight: 500; }
.quote-meta { display: flex; flex-wrap: wrap; gap: 0.6em; margin: 0.15em 0 0.45em; }
.changed { color: var(--ws-orange); }
summary { color: var(--ws-muted); cursor: pointer; font-size: 0.9em; }
.snapshot {
  border: 1px solid var(--ws-line);
  border-radius: 0.4em;
  margin-top: 0.55em;
  overflow: hidden;
}
.snapshot > span {
  display: block;
  padding: 0.3em 0.65em;
  font-size: 0.85em;
  color: var(--ws-muted);
}
pre {
  margin: 0;
  padding: 0.6em;
  overflow: auto;
  max-height: 17em;
  font: 0.9em/1.55 var(--font-mono);
  tab-size: 2;
}
.selected pre { background: var(--ws-side); }
.original pre { background: color-mix(in srgb, var(--ws-red) 6%, var(--ws-surface)); }
.modified pre { background: color-mix(in srgb, var(--ws-green) 7%, var(--ws-surface)); }
</style>
