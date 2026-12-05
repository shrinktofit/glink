<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import {
  branchDeletionChecks,
  BranchDeletionCheck,
  PreflightState,
  type BranchDeletionPlan,
  type BranchDeletionProgress,
} from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.js';
import PreflightChecks from '../preflight-checks.vue';
import CommitMergeCheck from './commit-merge-check.vue';

const { t } = useI18n();

const props = defineProps<{ branch: string }>();
const emit = defineEmits<{ close: []; deleted: [] }>();
const repo = inject(gitRepoServiceKey)!;
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const plan = ref<BranchDeletionPlan>();
const progress = ref<BranchDeletionProgress[]>([]);
const loading = ref(false);
const working = ref(false);
const error = ref('');
let controller: AbortController | undefined;
const checks = computed(() => branchDeletionChecks.map((check) => ({
  ...check,
  description: t(`branchDeletion.checks.${check.id}`),
  state: PreflightState.pending,
  ...progress.value.find((update) => update.id === check.id),
})));
const canDelete = computed(() => !!plan.value?.token && !loading.value && !working.value
  && checks.value.every((check) =>
    check.state === PreflightState.ok || check.state === PreflightState.warn));

async function prepare() {
  if (working.value) {
    return;
  }
  controller?.abort();
  const request = new AbortController();
  controller = request;
  loading.value = true;
  error.value = '';
  progress.value = [];
  plan.value = undefined;
  try {
    const prepared = await repo.planBranchDeletion(props.branch, (update) => {
      if (!request.signal.aborted) {
        progress.value = progress.value.filter((item) => item.id !== update.id).concat(update);
      }
    }, request.signal);
    if (!request.signal.aborted) {
      plan.value = prepared;
      progress.value = prepared.checks;
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const active = checks.value.find((check) => check.state === PreflightState.inProgress)
        ?? checks.value.find((check) => check.state === PreflightState.pending);
      if (active) {
        progress.value = progress.value.filter((item) => item.id !== active.id).concat({
          id: active.id,
          state: PreflightState.error,
          detail: message,
        });
      } else {
        error.value = message;
      }
    }
  } finally {
    if (!request.signal.aborted) {
      loading.value = false;
    }
  }
}

async function remove() {
  if (!canDelete.value) {
    return;
  }
  const token = plan.value!.token!;
  working.value = true;
  error.value = '';
  try {
    await repo.deleteBranch(token);
    emit('deleted');
    emit('close');
  } catch (cause: unknown) {
    // Confirmation tokens are consumed even if execution fails; never blindly retry a write.
    plan.value = undefined;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    working.value = false;
  }
}

onMounted(() => {
  dialog.value!.showModal();
  void prepare();
});
onUnmounted(() => controller?.abort());
</script>

<template>
  <dialog
    ref="dialog"
    class="branch-delete-dialog workspace-theme ws-panel"
    aria-labelledby="delete-branch-title"
    :aria-busy="loading || working"
    @cancel="working ? $event.preventDefault() : emit('close')"
  >
    <h2 id="delete-branch-title">
      {{ t('branchDeletion.title', { branch }) }}
    </h2>
    <preflight-checks
      :checks="checks.filter((check) =>
        !plan?.token || plan.retainingRefs.length || check.id !== BranchDeletionCheck.commits)"
    />
    <commit-merge-check
      v-if="plan?.token && !plan.retainingRefs.length"
      :key="plan.token"
      :check="(options, signal) => repo.checkBranchMerge(plan!.token!, options, signal)"
      :disabled="working"
    />
    <p
      v-if="working"
      class="execution"
      role="status"
    >
      <v-progress-circular
        indeterminate
        :size="16"
        :width="2"
      />
      {{ t('branchDeletion.working') }}
    </p>
    <p
      v-if="plan?.token"
      class="muted"
    >
      {{ t('branchDeletion.scope') }}
    </p>
    <p
      v-if="error"
      class="error"
      role="alert"
    >
      {{ error }}
    </p>
    <footer class="ws-actions">
      <button
        type="button"
        class="ws-button"
        :disabled="working"
        @click="emit('close')"
      >
        {{ t('common.cancel') }}
      </button>
      <button
        type="button"
        class="ws-button"
        :disabled="loading || working"
        @click="prepare"
      >
        {{ t('common.recheck') }}
      </button>
      <button
        type="button"
        class="ws-button destructive"
        :disabled="!canDelete"
        @click="remove"
      >
        {{ t('common.confirmDelete') }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped lang="less">
.branch-delete-dialog {
  width: min(46em, calc(100vw - 3em));
  max-height: calc(100dvh - 3em);
  margin: auto;
  padding: 1.5em;
  border: 1px solid var(--ws-line);
  border-radius: .7em;
  background: var(--ws-side);
  color: var(--ws-text);
  overflow: auto;
}
.branch-delete-dialog::backdrop { background: #18223466; }
h2 { font-size: 1.15em; margin-bottom: .7em; overflow-wrap: anywhere; }
p { margin: .6em 0; overflow-wrap: anywhere; }
.execution { display: flex; align-items: center; gap: .65em; }
.error { color: #c13b35; white-space: pre-wrap; }
.destructive { background: #ac342b; color: white; }
footer { flex-wrap: wrap; margin-top: 1.2em; }
</style>
