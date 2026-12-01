<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import {
  worktreePreflightChecks,
  PreflightState,
  WorktreeDeletionPhase,
  type WorktreePreflightProgress,
  type WorktreeDeletionPlan,
  type WorktreeDeletionResult,
  type WorktreeDeletionProgress,
} from '@glink/protocol/git';
import { appKey } from '../../app-context.js';
import { RouteName } from '../../router.js';
import PreflightChecks from '../preflight-checks.vue';
import { useRecentEntriesStore } from '../../ui-state/recent-entries-store.js';

const { t } = useI18n();

const props = defineProps<{ path: string }>();
const emit = defineEmits<{ close: [] }>();
const app = inject(appKey)!;
const recents = useRecentEntriesStore();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const plan = ref<WorktreeDeletionPlan>();
const result = ref<WorktreeDeletionResult>();
const loading = ref(false);
const working = ref(false);
const error = ref('');
const checks = ref<WorktreePreflightProgress[]>([]);
const executionPlan = ref<WorktreeDeletionPlan>();
const progress = ref<WorktreeDeletionProgress>();
const targetProgress = ref<Record<string, WorktreeDeletionProgress>>({});
let controller: AbortController | undefined;
const canDelete = computed(() => !!plan.value && !loading.value && !working.value
  && checks.value.every((check) =>
    check.state === PreflightState.ok || check.state === PreflightState.warn));
const completed = computed(() => result.value?.deleted.length ?? progress.value?.completed ?? 0);
const executionRows = computed(() => executionPlan.value?.worktrees.map((target) => {
  const update = targetProgress.value[target.path];
  const phase = update?.phase ?? WorktreeDeletionPhase.queued;
  const interrupted = !!update && !!error.value && !working.value && !result.value
    && phase !== WorktreeDeletionPhase.deleted && phase !== WorktreeDeletionPhase.failed;
  const reference = executionPlan.value!.references.find((entry) =>
    entry.worktreePath.replaceAll('\\', '/').toLowerCase()
    === target.path.replaceAll('\\', '/').toLowerCase());
  return {
    path: target.path,
    name: reference?.projectName ?? target.path.replaceAll('\\', '/').split('/').at(-1),
    state: phase === WorktreeDeletionPhase.deleted
      ? PreflightState.ok
      : phase === WorktreeDeletionPhase.failed
        ? PreflightState.error
        : interrupted
          ? PreflightState.warn
          : phase === WorktreeDeletionPhase.queued
            ? PreflightState.pending
            : PreflightState.inProgress,
    description: interrupted
      ? t('worktreeDeletion.interrupted', { phase: t(`worktreeDeletion.phases.${phase}`) })
      : result.value && phase === WorktreeDeletionPhase.queued
        ? t('worktreeDeletion.notExecuted')
        : t(`worktreeDeletion.phases.${phase}`),
    detail: update?.detail,
  };
}) ?? []);
const executionSummary = computed(() => {
  if (working.value) {
    return progress.value && t(`worktreeDeletion.phases.${progress.value.phase}`);
  }
  if (!result.value) {
    return t('worktreeDeletion.incomplete');
  }
  if (result.value.failed) {
    return t('worktreeDeletion.stopped');
  }
  return result.value.recordErrors.length
    ? t('worktreeDeletion.recordsIncomplete')
    : t('worktreeDeletion.complete');
});

async function prepare() {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  checks.value = worktreePreflightChecks.map((check) => ({
    id: check.id,
    state: PreflightState.pending,
  }));
  loading.value = true;
  error.value = '';
  plan.value = undefined;
  executionPlan.value = undefined;
  progress.value = undefined;
  targetProgress.value = {};
  result.value = undefined;
  try {
    const prepared = await app.workspaceService.planWorktreeDeletion(props.path, (progress) => {
      if (!request.signal.aborted) {
        checks.value = checks.value.map((check) => check.id === progress.id ? progress : check);
      }
    }, request.signal);
    if (!request.signal.aborted) {
      plan.value = prepared;
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      error.value = String(cause);
      if (!checks.value.some((check) => check.state === PreflightState.error)) {
        const active = checks.value.find((check) =>
          check.state === PreflightState.inProgress)
        ?? checks.value.find((check) => check.state === PreflightState.pending);
        if (active) {
          checks.value = checks.value.map((check) => check.id === active.id
            ? { ...check, state: PreflightState.error, detail: String(cause) }
            : check);
        }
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
  working.value = true;
  error.value = '';
  executionPlan.value = plan.value!;
  progress.value = {
    phase: WorktreeDeletionPhase.queued,
    completed: 0,
    total: executionPlan.value.worktrees.length,
  };
  const token = executionPlan.value.token;
  plan.value = undefined;
  try {
    result.value = await app.workspaceService.deleteWorktree(token, (update) => {
      progress.value = update;
      if (update.worktreePath) {
        targetProgress.value[update.worktreePath] = update;
      }
    });
    if (result.value.deleted.length) {
      recents.removeWorktrees(result.value.deleted);
      await leaveDeletedWorktree(result.value.deleted);
      app.deletionVersion.value++;
      await app.refreshCatalog();
    }
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    working.value = false;
  }
}

async function leaveDeletedWorktree(deleted: readonly string[]) {
  const route = app.router.currentRoute.value;
  if (route.name !== RouteName.worktree) {
    return;
  }
  const current = String(route.params.worktreePath).replaceAll('\\', '/').toLowerCase();
  const target = executionPlan.value!.worktrees.find((entry) => {
    const root = entry.path.replaceAll('\\', '/').toLowerCase();
    return deleted.includes(entry.path) && (current === root || current.startsWith(`${root}/`));
  });
  if (!target) {
    return;
  }
  if (!target.main) {
    try {
      const main = await app.gitService.getRepositoryOverview(target.mainWorktreePath);
      if (app.router.currentRoute.value !== route) {
        return;
      }
      const failure = await app.router.replace({
        name: RouteName.worktree,
        params: { worktreePath: main.rootPath.replaceAll('\\', '/') },
      });
      if (!failure) {
        return;
      }
    } catch (cause: unknown) {
      console.warn('Cannot open the main worktree after deletion.', cause);
    }
  }
  if (app.router.currentRoute.value === route) {
    await app.router.replace({ name: RouteName.starter });
  }
}

async function retryRecords() {
  working.value = true;
  error.value = '';
  progress.value = {
    phase: WorktreeDeletionPhase.records,
    completed: completed.value,
    total: executionPlan.value!.worktrees.length,
  };
  try {
    const response = await app.workspaceService.retryDeletionRecordCleanup(
      result.value!.cleanupToken!,
    );
    result.value!.recordErrors = response.recordErrors;
    app.deletionVersion.value++;
    await app.refreshCatalog();
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    working.value = false;
  }
}

onUnmounted(() => {
  controller?.abort();
});
onMounted(() => {
  dialog.value!.showModal();
  void prepare();
});
</script>
<template>
  <dialog
    ref="dialog"
    class="delete-dialog workspace-theme ws-panel"
    aria-labelledby="delete-worktree-title"
    @cancel="working ? $event.preventDefault() : emit('close')"
  >
    <h2 id="delete-worktree-title">
      {{ t('worktreeDeletion.title') }}
    </h2>
    <p class="path">
      {{ path }}
    </p>
    <template v-if="!executionPlan">
      <p
        v-if="loading"
        role="status"
      >
        {{ t('worktreeDeletion.checking') }}
      </p>
      <preflight-checks
        :checks="checks.map((check) => ({
          ...check,
          description: t(`worktreeDeletion.checks.${check.id}`),
        }))"
      />
      <template v-if="plan">
        <p class="warning">
          {{ t('worktreeDeletion.irreversible') }}
        </p>
        <ul>
          <li
            v-for="target in plan.worktrees"
            :key="target.path"
          >
            <strong>{{ target.main
              ? t('worktreeDeletion.mainWorktree')
              : t('worktreeDeletion.linkedWorktree') }}</strong>
            <span class="path">{{ target.path }}</span>
            <small
              v-if="target.main"
              class="warning"
            >{{ t('worktreeDeletion.repositoryData') }}</small>
            <small v-else-if="target.branch">
              {{ t('worktreeDeletion.keepBranch', {
                branch: target.branch.replace('refs/heads/', ''),
              }) }}
            </small>
            <small v-else>{{ t('worktreeDeletion.keepRepository') }}</small>
            <small v-if="target.detached">
              {{ t('worktreeDeletion.detachedHead', { head: target.head }) }}
            </small>
            <small
              v-if="!target.main && target.head && !target.survivingRefs.length"
              class="warning"
            >{{ t('worktreeDeletion.commitRisk') }}</small>
          </li>
        </ul>
        <template v-if="plan.references.length">
          <p>{{ t('worktreeDeletion.removeReferences') }}</p>
          <ul>
            <li
              v-for="reference in plan.references"
              :key="`${reference.workspaceId}/${reference.projectId}`"
            >
              {{ reference.workspaceName }} / {{ reference.projectName }}
            </li>
          </ul>
        </template>
        <p
          v-else
          class="muted"
        >
          {{ t('worktreeDeletion.noReferences') }}
        </p>
      </template>
    </template>
    <section
      v-else
      class="execution"
      :aria-label="t('worktreeDeletion.executionProgress')"
    >
      <ol class="progress-list execution-targets">
        <li
          v-for="target in executionRows"
          :key="target.path"
          :class="target.state"
        >
          <div class="check-heading">
            <v-progress-circular
              v-if="target.state === PreflightState.inProgress"
              indeterminate
              :size="16"
              :width="2"
              :aria-label="t('worktreeDeletion.deleting')"
            />
            <span
              v-else
              class="check-icon"
              aria-hidden="true"
            >{{
              target.state === PreflightState.pending ? '●'
              : target.state === PreflightState.ok ? '✓'
                : target.state === PreflightState.warn ? '⚠' : '✕'
            }}</span>
            <strong>{{ target.name }}</strong>
          </div>
          <div class="check-detail">
            <span class="path">{{ target.path }}</span>
            <p class="target-step">
              {{ target.description }}
            </p>
            <p v-if="target.detail">
              {{ target.detail }}
            </p>
          </div>
        </li>
      </ol>
      <div
        class="execution-summary"
        role="status"
        aria-live="polite"
      >
        <span>{{ t('worktreeDeletion.completedCount', {
          completed, total: executionRows.length,
        }) }}</span>
        <span class="current-operation">
          <v-progress-circular
            v-if="working"
            indeterminate
            :size="14"
            :width="2"
            aria-hidden="true"
          />
          {{ executionSummary }}
        </span>
      </div>
      <v-progress-linear
        :model-value="completed / executionRows.length * 100"
        :height="4"
        rounded
        color="primary"
        :aria-label="t('worktreeDeletion.completedLabel')"
      />
    </section>
    <template v-if="result">
      <p
        v-if="result.failed"
        class="ws-error"
        role="alert"
      >
        {{ t('worktreeDeletion.failed', { path: result.failed.path, error: result.failed.error }) }}
      </p>
      <p
        v-for="entry in result.recordErrors"
        :key="entry.workspaceId"
        class="ws-error"
        role="alert"
      >
        {{ t('worktreeDeletion.recordError', {
          workspace: entry.workspaceId, error: entry.error,
        }) }}
      </p>
    </template>
    <p
      v-if="error"
      class="ws-error"
      role="alert"
    >
      {{ error }}
    </p>
    <footer class="ws-actions">
      <button
        class="ws-button"
        :disabled="working"
        @click="emit('close')"
      >
        {{ executionPlan ? t('common.close') : t('common.cancel') }}
      </button>
      <button
        v-if="error && !result"
        class="ws-button"
        :disabled="working || loading"
        @click="prepare"
      >
        {{ t('common.recheck') }}
      </button>
      <button
        v-if="result?.recordErrors.length && result.cleanupToken"
        class="ws-button"
        :disabled="working"
        @click="retryRecords"
      >
        {{ t('worktreeDeletion.retryRecords') }}
      </button>
      <button
        v-if="!executionPlan"
        class="ws-button destructive"
        :disabled="!canDelete"
        @click="remove"
      >
        {{ t('worktreeDeletion.confirm') }}
      </button>
    </footer>
  </dialog>
</template>
<style scoped lang="less">
.delete-dialog { width: min(46em, calc(100vw - 3em)); max-height: calc(100dvh - 3em);
  margin: auto; padding: 1.5em; border: 1px solid var(--ws-line); border-radius: .7em;
  background: var(--ws-side); color: var(--ws-text); overflow: auto; }
.delete-dialog::backdrop { background: #18223466; }
.progress-list { list-style: none; padding: 0; margin: 1em 0; }
.check-heading { display: flex; align-items: center; gap: .65em; }
.check-icon { width: 1em; text-align: center; flex-shrink: 0; font-weight: 700; }
.progress-list .pending { color: #9299a3; }
.progress-list .in-progress { color: var(--ws-text); }
.progress-list .ok { color: #25804b; }
.progress-list .warn { color: #a9750a; }
.progress-list .error { color: #c13b35; }
.execution { margin: 1em 0 1.5em; }
.execution-targets > li { margin: 1em 0; }
.execution-targets .path { opacity: .8; }
.execution-targets p { margin-bottom: 0; }
.target-step { margin-top: .35em; }
.execution-summary { display: flex; justify-content: space-between; align-items: center;
  flex-wrap: wrap; gap: .5em 1em; margin: 1.2em 0 .6em; font-size: .9em; }
.current-operation { display: inline-flex; align-items: center; gap: .5em; }
.check-detail {
  margin: .3em 0 0 1.8em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: .9em;
}
h2 { font-size: 1.15em; margin-bottom: .7em; }
p, ul { margin-bottom: 1em; }
ul { padding-left: 1.4em; }
li { margin: .5em 0; }
.path { display: block; overflow-wrap: anywhere; font-size: .9em; }
small { display: block; margin-top: .2em; }
.warning { color: #a33a27; }
.destructive { background: #ac342b; color: white; }
footer { flex-wrap: wrap; }
</style>
