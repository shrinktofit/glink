<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  CommitMergeStatus,
  type CommitMergeResult,
} from '@glink/protocol/git';
import { useCommitMerge } from './use-commit-merge.ts';

const props = defineProps<{
  check: (
    options: { pullRequest?: string; refresh?: boolean }, signal: AbortSignal,
  ) => Promise<CommitMergeResult>;
  label?: string;
  disabled?: boolean;
}>();
const { t } = useI18n();
const { result, loading, query } = useCommitMerge(
  (options, signal) => props.check(options, signal), () => props.disabled,
);
const specifying = ref(false);
const pullRequest = ref('');
const input = useTemplateRef<HTMLInputElement>('input');
const confirmed = computed(() => result.value?.status === CommitMergeStatus.confirmed);
const summary = computed(() => loading.value
  ? t('commitMerge.checking')
  : confirmed.value
    ? t(result.value?.pullRequests.length ? 'commitMerge.merged' : 'commitMerge.retained')
    : result.value?.status === CommitMergeStatus.partial
      ? t('commitMerge.partial', { count: result.value.uncovered })
      : t('commitMerge.unconfirmed'));

async function queryMerge(refresh = false) {
  await query({ pullRequest: pullRequest.value.trim() || undefined, refresh });
  if (result.value?.status === CommitMergeStatus.confirmed) {
    specifying.value = false;
  }
}

async function specify() {
  specifying.value = !specifying.value;
  if (specifying.value) {
    await nextTick();
    input.value?.focus();
  }
}

</script>

<template>
  <div
    class="commit-merge-check"
    :class="{ confirmed, warning: !confirmed && !loading }"
    :title="confirmed && result?.pullRequests.length ? t('commitMerge.history') : undefined"
    :aria-busy="loading"
    role="status"
    aria-live="polite"
  >
    <div class="merge-heading">
      <v-progress-circular
        v-if="loading"
        indeterminate
        :size="14"
        :width="2"
      />
      <svg
        v-else
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
      >
        <path
          v-if="confirmed"
          d="m3 8 3 3 7-8"
        />
        <path
          v-else
          d="M8 2 1.5 14h13L8 2ZM8 6v4m0 1.5v.5"
        />
      </svg>
      <span>{{ label ? `${label} · ` : '' }}{{ summary }}</span>
    </div>
    <div
      v-for="pull in result?.pullRequests"
      :key="pull.id"
      class="merge-record"
    >
      <a
        :href="pull.url"
        target="_blank"
        rel="noopener noreferrer"
      >PR #{{ pull.id }}</a>
      <span>{{ pull.retainingRefs.map((ref) =>
        ref.replace(/^refs\/(?:heads|remotes|tags)\//, '')).join(', ') }}</span>
    </div>
    <p
      v-if="!loading && !confirmed && result?.reason"
      class="merge-reason muted"
      :title="result.detail"
    >
      {{ t(`commitMerge.reasons.${result.reason}`) }}
      <span v-if="result.detail"> · {{ result.detail }}</span>
    </p>
    <div
      v-if="!confirmed"
      class="merge-actions"
    >
      <button
        v-if="!loading"
        type="button"
        :disabled="disabled"
        @click="queryMerge(true)"
      >
        {{ t('commitMerge.retry') }}
      </button>
      <button
        type="button"
        data-specify-pr
        :disabled="disabled"
        @click="specify"
      >
        {{ t('commitMerge.specify') }}
      </button>
    </div>
    <form
      v-if="specifying"
      class="merge-input"
      @submit.prevent="queryMerge(true)"
    >
      <input
        ref="input"
        v-model="pullRequest"
        type="text"
        :aria-label="t('commitMerge.input')"
        :placeholder="t('commitMerge.input')"
        :disabled="disabled"
      >
      <button
        type="submit"
        class="ws-button"
        :disabled="disabled || !pullRequest.trim()"
      >
        {{ t('commitMerge.check') }}
      </button>
    </form>
  </div>
</template>

<style scoped lang="less">
.commit-merge-check { margin: .6em 0; font-size: .85em; }
.merge-heading { display: flex; align-items: center; gap: .5em; }
.merge-heading svg { width: 1em; height: 1em; flex-shrink: 0; }
.confirmed { color: #25804b; }
.warning { color: #a33a27; }
.merge-record, .merge-actions { display: flex; flex-wrap: wrap; gap: .7em; margin: .3em 0 0 1.5em; }
.merge-record a { color: var(--ws-accent, #326aca); text-decoration: none; }
.merge-record a:hover { text-decoration: underline; }
.merge-reason { margin: .3em 0 0 1.5em; overflow-wrap: anywhere; }
.merge-actions button { padding: 0; border: 0; background: none;
  color: var(--ws-accent, #326aca); cursor: pointer; font: inherit; }
.merge-actions button:disabled { opacity: .5; cursor: default; }
.merge-input { display: flex; gap: .5em; margin-top: .5em; }
.merge-input input { min-width: 0; flex: 1; padding: .4em .5em;
  border: 1px solid var(--ws-line); border-radius: .3em; background: var(--ws-bg);
  color: var(--ws-text); font: inherit; }
</style>
