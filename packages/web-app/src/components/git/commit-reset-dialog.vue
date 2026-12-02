<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { GitResetMode, type GitResetPlan } from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.ts';
import GitActionDialog from './git-action-dialog.vue';

const props = defineProps<{ target: string; branch?: string }>();
const emit = defineEmits<{ close: []; changed: []; reset: [head: string] }>();
const { t } = useI18n();
const repo = inject(gitRepoServiceKey)!;
const mode = ref(GitResetMode.mixed);
const plan = ref<GitResetPlan>();
const loading = ref(false);
const working = ref(false);
const error = ref('');
const lifecycle = new AbortController();
let controller: AbortController | undefined;
const canReset = computed(() => !!plan.value && !loading.value && !working.value && !error.value);

async function prepare() {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  plan.value = undefined;
  loading.value = true;
  error.value = '';
  try {
    const prepared = await repo.prepareReset(props.target, request.signal);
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

async function reset() {
  if (!canReset.value) {
    return;
  }
  working.value = true;
  try {
    const result = await repo.resetHead({
      target: props.target,
      mode: mode.value,
      expected: plan.value!.current,
      fingerprint: plan.value!.fingerprint,
    });
    if (!lifecycle.signal.aborted) {
      emit('reset', result.head);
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

onMounted(prepare);
onUnmounted(() => {
  lifecycle.abort();
  controller?.abort();
});
</script>

<template>
  <git-action-dialog
    :title="t('historyActions.resetTitle', { branch: plan?.current.branch ?? branch ?? 'HEAD' })"
    :working="working"
    @close="emit('close')"
  >
    <p class="muted">
      {{ t('historyActions.atCommit', { sha: target.slice(0, 8) }) }}
    </p>
    <div class="field">
      <label for="git-reset-mode">{{ t('historyActions.resetMode') }}</label>
      <select
        id="git-reset-mode"
        v-model="mode"
        :disabled="working"
      >
        <option
          v-for="value in Object.values(GitResetMode)"
          :key="value"
          :value="value"
        >
          {{ value }}
        </option>
      </select>
    </div>
    <p :class="mode === GitResetMode.hard ? 'warning' : 'muted'">
      {{ t(`historyActions.resetModes.${mode}`) }}
    </p>
    <p
      v-if="loading"
      class="status"
      role="status"
    >
      {{ t('historyActions.checking') }}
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
        :disabled="loading || working"
        @click="prepare"
      >
        {{ t('common.recheck') }}
      </button>
      <button
        :class="mode === GitResetMode.hard ? 'destructive' : 'primary'"
        :disabled="!canReset"
        @click="reset"
      >
        {{ working ? t('historyActions.working') : t('historyActions.reset') }}
      </button>
    </template>
  </git-action-dialog>
</template>
