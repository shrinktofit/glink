<script setup lang="ts">
import { computed, inject, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  GitReplayOperation,
  PreflightState,
  type GitCommit,
  type GitReplayPlan,
  type GitReplayResult,
} from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.ts';
import PreflightChecks from '../preflight-checks.vue';
import GitActionDialog from './git-action-dialog.vue';

const props = defineProps<{ operation: GitReplayOperation; commits: readonly GitCommit[] }>();
const emit = defineEmits<{ close: []; changed: []; applied: [result: GitReplayResult] }>();
const { t } = useI18n();
const repo = inject(gitRepoServiceKey)!;
const directCommit = ref(true);
const mainlines = ref<Record<string, number>>(Object.fromEntries(props.commits
  .filter((commit) => commit.parents.length > 1).map((commit) => [commit.sha, 1])));
const parents = new Map(props.commits.map((commit) => [commit.sha, commit.parents]));
const plan = ref<GitReplayPlan>();
const loading = ref(false);
const working = ref(false);
const started = ref(false);
const progress = ref<Record<string, boolean>>({});
const error = ref('');
const lifecycle = new AbortController();
let controller: AbortController | undefined;
const title = computed(() => t(props.operation === GitReplayOperation.cherryPick
  ? 'historyActions.cherryPickTitle'
  : 'historyActions.revertTitle', { count: props.commits.length }, props.commits.length));
const target = computed(() => ({
  operation: props.operation,
  commits: props.commits.map((commit) => ({
    sha: commit.sha,
    mainline: commit.parents.length > 1 ? mainlines.value[commit.sha] : undefined,
  })),
  commit: directCommit.value,
}));
const checks = computed(() => props.commits.map((commit) => {
  const step = plan.value?.steps.find((step) => step.sha === commit.sha);
  const state = started.value
    ? progress.value[commit.sha] === true
      ? PreflightState.ok
      : progress.value[commit.sha] === false
        ? working.value ? PreflightState.inProgress : PreflightState.error
        : PreflightState.pending
    : step?.state ?? PreflightState.pending;
  return {
    id: commit.sha,
    description: `${commit.sha.slice(0, 8)} ${commit.subject}`,
    state,
    detail: [step?.error, ...(step?.conflicts ?? [])].filter(Boolean).join('\n')
      || (step?.empty ? t('historyActions.empty') : undefined),
  };
}));
const canApply = computed(() => plan.value?.canExecute && !loading.value && !working.value
  && !error.value && !started.value);

async function prepare() {
  if (working.value) {
    return;
  }
  controller?.abort();
  const request = new AbortController();
  controller = request;
  loading.value = true;
  plan.value = undefined;
  error.value = '';
  started.value = false;
  progress.value = {};
  try {
    const prepared = await repo.prepareReplay(target.value, request.signal);
    if (!request.signal.aborted) {
      plan.value = prepared;
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!request.signal.aborted) {
      loading.value = false;
    }
  }
}

async function apply() {
  if (!canApply.value) {
    return;
  }
  working.value = true;
  started.value = true;
  try {
    const result = await repo.replayCommits({
      ...target.value,
      expected: plan.value!.current,
      fingerprint: plan.value!.fingerprint,
    }, ({ sha, completed }) => {
      if (!lifecycle.signal.aborted) {
        progress.value[sha] = completed;
      }
    });
    if (!lifecycle.signal.aborted) {
      emit('applied', result);
      emit('close');
    }
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!lifecycle.signal.aborted) {
      working.value = false;
      emit('changed');
    }
  }
}

watch(target, prepare, { immediate: true, flush: 'sync' });
onUnmounted(() => {
  lifecycle.abort();
  controller?.abort();
});
</script>

<template>
  <git-action-dialog
    :title="title"
    :working="working"
    @close="emit('close')"
  >
    <label class="checkbox">
      <input
        v-model="directCommit"
        type="checkbox"
        :disabled="working"
      >
      {{ t('historyActions.directCommit') }}
    </label>
    <p
      v-if="!directCommit"
      class="muted"
    >
      {{ t('historyActions.leaveUnstaged') }}
    </p>
    <p
      v-if="loading || working"
      class="status"
      role="status"
    >
      <v-progress-circular
        indeterminate
        :size="16"
        :width="2"
      />
      {{ working ? t('historyActions.working') : t('historyActions.checking') }}
    </p>
    <preflight-checks :checks="checks">
      <template #after-check="{ check }">
        <label
          v-if="parents.get(check.id)!.length > 1"
          class="field"
        >
          {{ t('historyActions.mainline') }}
          <select
            v-model="mainlines[check.id]"
            :disabled="working"
          >
            <option
              v-for="(parent, index) in parents.get(check.id)"
              :key="parent"
              :value="index + 1"
            >
              {{ index + 1 }} · {{ parent.slice(0, 8) }}
            </option>
          </select>
        </label>
      </template>
    </preflight-checks>
    <p
      v-if="plan?.canExecute && !loading && !started"
      class="muted"
    >
      {{ t('historyActions.noConflicts') }}
    </p>
    <p
      v-if="started"
      class="muted"
    >
      {{ t('historyActions.completed', {
        count: Object.values(progress).filter(Boolean).length,
        total: commits.length,
      }) }}
    </p>
    <p
      v-if="error || plan?.error"
      class="error"
      role="alert"
    >
      {{ error || plan?.error }}
    </p>
    <template #actions>
      <button
        type="button"
        :disabled="loading || working"
        @click="prepare"
      >
        {{ t('common.recheck') }}
      </button>
      <button
        type="button"
        class="primary"
        :disabled="!canApply"
        @click="apply"
      >
        {{ t('historyActions.apply') }}
      </button>
    </template>
  </git-action-dialog>
</template>
