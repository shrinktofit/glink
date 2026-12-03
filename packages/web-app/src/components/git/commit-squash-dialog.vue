<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitCommit, GitOperationResult, GitSquashPlan } from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.ts';
import GitActionDialog from './git-action-dialog.vue';

const props = defineProps<{
  commits: readonly GitCommit[];
  branch?: string;
  refresh: (result?: GitOperationResult) => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const repo = inject(gitRepoServiceKey)!;
const id = useId();
const plan = ref<GitSquashPlan>();
const loading = ref(true);
const working = ref(false);
const started = ref(false);
const summary = ref('');
const description = ref('');
const progress = ref('');
const error = ref('');
const lifecycle = new AbortController();
const canSquash = computed(() => !!plan.value && !!summary.value.trim()
  && !loading.value && !working.value && !started.value && !error.value);

onMounted(async () => {
  try {
    const prepared = await repo.prepareSquash({
      commits: props.commits.map((commit) => commit.sha),
    }, lifecycle.signal);
    if (!lifecycle.signal.aborted) {
      plan.value = prepared;
      const [subject, ...body] = prepared.message.split('\n');
      summary.value = subject;
      description.value = body.join('\n').trim();
    }
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    loading.value = false;
  }
});

async function squash() {
  if (!canSquash.value) {
    return;
  }
  working.value = true;
  started.value = true;
  let result: GitOperationResult | undefined;
  try {
    result = await repo.squashCommits({
      commits: plan.value!.commits.map((commit) => commit.sha),
      message: [summary.value.trim(), description.value.trim()].filter(Boolean).join('\n\n'),
      expected: plan.value!.current,
      fingerprint: plan.value!.fingerprint,
    }, (event) => {
      if ('progress' in event) {
        const line = event.progress.trim().split(/[\r\n]/u).filter(Boolean).at(-1);
        if (line) {
          progress.value = line;
        }
      }
    }, lifecycle.signal);
    error.value = result.error ?? '';
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!lifecycle.signal.aborted) {
      try {
        await props.refresh(result);
      } catch (cause: unknown) {
        error.value = cause instanceof Error ? cause.message : String(cause);
      }
      working.value = false;
      if (result && (!error.value || result.status.operation)) {
        emit('close');
      }
    }
  }
}

onUnmounted(() => lifecycle.abort());
</script>

<template>
  <git-action-dialog
    :title="t('squash.title', { count: commits.length })"
    :working="working"
    @close="emit('close')"
  >
    <p class="muted">
      {{ t('squash.target', { target: plan?.current.branch ?? branch ?? t('squash.detached') }) }}
    </p>
    <ol class="commits">
      <li
        v-for="commit in plan?.commits ?? commits"
        :key="commit.sha"
        :title="commit.sha"
      >
        <code>{{ commit.sha.slice(0, 8) }}</code><span>{{ commit.subject }}</span>
      </li>
    </ol>
    <p
      v-if="plan?.following"
      class="muted"
    >
      {{ t('squash.following', { count: plan.following }, plan.following) }}
    </p>
    <p
      v-if="loading"
      class="muted"
      role="status"
    >
      {{ t('squash.loading') }}
    </p>
    <template v-if="plan">
      <div class="field">
        <label :for="`${id}-summary`">{{ t('squash.summary') }}</label>
        <input
          :id="`${id}-summary`"
          v-model="summary"
          :disabled="working || started"
        >
      </div>
      <div class="field">
        <label :for="`${id}-description`">{{ t('common.description') }}</label>
        <textarea
          :id="`${id}-description`"
          v-model="description"
          rows="5"
          :disabled="working || started"
        />
      </div>
    </template>
    <p
      v-if="working"
      class="status progress"
      role="status"
    >
      {{ progress || t('squash.working') }}
    </p>
    <p
      v-if="error"
      class="error"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <button
        class="primary"
        :disabled="!canSquash"
        @click="squash"
      >
        {{ working ? t('squash.working') : t('squash.confirm') }}
      </button>
    </template>
  </git-action-dialog>
</template>

<style scoped lang="less">
.commits { max-height: 10em; overflow: auto; margin: 14px 0; padding: 0; list-style: none; }
li { display: flex; gap: 10px; align-items: baseline; margin: 7px 0; font-size: 13px; }
li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
code { flex-shrink: 0; color: var(--muted); font: 12px var(--font-mono); }
textarea { width: 100%; padding: 8px; border: 1px solid var(--divider); border-radius: 4px;
  background: var(--surface); color: var(--text); font: inherit; resize: vertical; }
.progress { overflow-wrap: anywhere; font-size: 13px; }
</style>
