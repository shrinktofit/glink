<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { VTooltip } from 'vuetify/components/VTooltip';
import {
  worktreePreflightChecks,
  WorktreePreflightCheck,
  PreflightState,
  WorktreeDeletionPhase,
  WorktreeDeletionState,
  type WorktreePreflightProgress,
  type WorktreeDeletionPlan,
  type WorktreeDeletionResult,
  type WorktreeDeletionProgress,
  type WorkspaceWorktreeDeletionInspection,
} from '@glink/protocol/git';
import { appKey } from '../../app-context.js';
import { RouteName } from '../../router.js';
import PreflightChecks from '../preflight-checks.vue';
import CommitMergeCheck from './commit-merge-check.vue';
import WorktreeDeletionStatus from './worktree-deletion-status.vue';
import { useRecentEntriesStore } from '../../ui-state/recent-entries-store.js';

const { t } = useI18n();

const props = defineProps<{
  path?: string;
  workspace?: { id: string; name: string };
  projectIds?: readonly string[];
}>();
const emit = defineEmits<{ close: [] }>();
const app = inject(appKey)!;
const recents = useRecentEntriesStore();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const plan = ref<WorktreeDeletionPlan>();
const inspection = ref<WorkspaceWorktreeDeletionInspection>();
const checked = ref<string[]>([]);
const scopedProjectIds = ref(props.projectIds);
const removeWorkspace = ref(false);
const workspaceRemoved = ref(false);
const result = ref<WorktreeDeletionResult>();
const loading = ref(false);
const working = ref(false);
const error = ref('');
const checks = ref<WorktreePreflightProgress[]>([]);
const executionPlan = ref<WorktreeDeletionPlan>();
const progress = ref<WorktreeDeletionProgress>();
const targetProgress = ref<Record<string, WorktreeDeletionProgress>>({});
let controller: AbortController | undefined;

function pathKey(path: string) {
  return path.replaceAll('\\', '/').replace(/\/$/, '');
}

const candidates = computed(() => {
  const entries = inspection.value?.candidates.flatMap((candidate) => {
    const targets = candidate.worktrees.length ? candidate.worktrees : [undefined];
    return targets.map((target) => {
      const path = pathKey(target?.path ?? candidate.path);
      const references = candidate.references.filter((reference) =>
        pathKey(reference.worktreePath) === path);
      const names = references.filter((reference) => reference.workspaceId === props.workspace?.id)
        .map((reference) => reference.projectName);
      const name = names.length
        ? names.join(' / ')
        : pathKey(candidate.path) === path
          ? candidate.projectNames.join(' / ')
          : path.split('/').at(-1)!;
      const shared = references.some((reference) => reference.workspaceId !== props.workspace?.id);
      return {
        path,
        target,
        references,
        name,
        shared,
        error: pathKey(candidate.path) === path ? candidate.error : undefined,
      };
    });
  }) ?? [];
  const nodes = entries.map((entry) => ({
    ...entry,
    ancestors: entries.filter((parent) => entry.path.startsWith(`${parent.path}/`))
      .toSorted((a, b) => a.path.length - b.path.length),
  }));
  const ordered: typeof nodes = [];

  function append(parent?: string) {
    for (const node of nodes.filter((entry) => entry.ancestors.at(-1)?.path === parent)) {
      ordered.push(node);
      append(node.path);
    }
  }

  append();
  return ordered;
});
const selected = computed(() => candidates.value.filter((candidate) =>
  checked.value.includes(candidate.path) || candidate.ancestors.some((ancestor) =>
    checked.value.includes(ancestor.path))).map((candidate) => candidate.path));
const canDelete = computed(() => !loading.value && !working.value && (props.workspace
  ? !!inspection.value && selected.value.length > 0 && candidates.value.every((candidate) =>
    !selected.value.includes(candidate.path) || (!candidate.error && !candidate.shared))
  : !!plan.value && checks.value.every((check) =>
    check.state === PreflightState.ok || check.state === PreflightState.warn)));
const displayChecks = computed(() => checks.value.map((check) => {
  if (check.id !== WorktreePreflightCheck.review || !plan.value) {
    return { ...check, description: t(`worktreeDeletion.checks.${check.id}`) };
  }
  const multiple = plan.value.worktrees.length > 1;
  const warnings = plan.value.worktrees.filter((target) => target.changes)
    .map((target) => `${multiple ? `${target.path}: ` : ''}${t('workspaceDeletion.dirty')}`);
  return {
    ...check,
    description: t(`worktreeDeletion.checks.${check.id}`),
    state: warnings.length || plan.value.worktrees.some((target) =>
      target.state === WorktreeDeletionState.checkout
      && target.repositoryDataOwner && !target.submoduleParent)
      ? PreflightState.warn
      : PreflightState.ok,
    detail: warnings.length ? warnings.join('\n') : undefined,
  };
}));
const canRemoveWorkspace = computed(() => !props.projectIds && candidates.value.length > 0
  && candidates.value.every((candidate) =>
    !candidate.error && !candidate.shared && selected.value.includes(candidate.path)));
watch(canRemoveWorkspace, (enabled) => {
  if (!enabled) {
    removeWorkspace.value = false;
  }
});
const canRetryWorkspaceRemoval = computed(() => removeWorkspace.value && !workspaceRemoved.value
  && result.value && !result.value.failed && !result.value.remaining.length
  && !result.value.recordErrors.length);
const completed = computed(() => result.value?.deleted.length ?? progress.value?.completed ?? 0);
const executionRows = computed(() => executionPlan.value?.worktrees.map((target) => {
  const update = targetProgress.value[target.path];
  const phase = update?.phase ?? WorktreeDeletionPhase.queued;
  const interrupted = !!update && !!error.value && !working.value && !result.value
    && phase !== WorktreeDeletionPhase.deleted && phase !== WorktreeDeletionPhase.failed;
  const reference = executionPlan.value!.references.find((entry) =>
    (!props.workspace || entry.workspaceId === props.workspace.id)
    && entry.worktreePath.replaceAll('\\', '/').toLowerCase()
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
    return error.value && progress.value
      ? t('worktreeDeletion.interrupted', {
        phase: t(`worktreeDeletion.phases.${progress.value.phase}`),
      })
      : t('worktreeDeletion.incomplete');
  }
  if (result.value.failed) {
    return t('worktreeDeletion.stopped');
  }
  return result.value.recordErrors.length
    ? t('worktreeDeletion.recordsIncomplete')
    : t('worktreeDeletion.complete');
});
const executionState = computed(() => {
  if (working.value) {
    return PreflightState.inProgress;
  }
  if (error.value || result.value?.failed) {
    return PreflightState.error;
  }
  if (!result.value || result.value.recordErrors.length) {
    return PreflightState.warn;
  }
  return PreflightState.ok;
});

function selectCandidate(path: string, event: Event) {
  const paths = new Set(checked.value);
  if ((event.target as HTMLInputElement).checked) {
    paths.add(path);
  } else {
    paths.delete(path);
  }
  checked.value = [...paths];
}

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
  inspection.value = undefined;
  removeWorkspace.value = false;
  try {
    if (props.workspace) {
      const prepared = await app.workspaceService.inspectWorkspaceWorktreeDeletion(
        props.workspace.id, request.signal, scopedProjectIds.value,
      );
      if (!request.signal.aborted) {
        inspection.value = prepared;
        checked.value = candidates.value.filter((candidate) =>
          !candidate.error && !candidate.shared && !!candidate.target
          && (candidate.target.state === WorktreeDeletionState.residue
            || !candidate.target.main || !!candidate.target.submoduleParent)
          && !candidate.target.changes
          && (candidate.target.state !== WorktreeDeletionState.checkout
            || !candidate.target.head || candidate.target.survivingRefs.length > 0))
          .map((candidate) => candidate.path);
      }
      return;
    }
    const prepared = await app.workspaceService.planWorktreeDeletion(props.path!, (progress) => {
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
  try {
    if (props.workspace) {
      plan.value = await app.workspaceService.planWorkspaceWorktreeDeletion(
        props.workspace.id, inspection.value!.token, [...selected.value],
      );
    }
    executionPlan.value = plan.value!;
    progress.value = { phase: WorktreeDeletionPhase.queued,
      completed: 0,
      total: executionPlan.value.worktrees.length };
    const token = executionPlan.value.token;
    plan.value = undefined;
    result.value = await app.workspaceService.deleteWorktree(token, (update) => {
      progress.value = update;
      if (update.worktreePath) {
        targetProgress.value[update.worktreePath] = update;
      }
    });
    if (result.value.deleted.length) {
      if (scopedProjectIds.value) {
        const deletedIds = new Set(executionPlan.value.references.filter((reference) =>
          reference.workspaceId === props.workspace!.id && result.value!.deleted.some((path) =>
            pathKey(reference.worktreePath) === pathKey(path)))
          .map((reference) => reference.projectId));
        scopedProjectIds.value = scopedProjectIds.value.filter((id) => !deletedIds.has(id));
      }
      recents.removeWorktrees(result.value.deleted);
      await leaveDeletedWorktree(result.value.deleted);
      if (canRetryWorkspaceRemoval.value) {
        try {
          await removeWorkspaceRecord();
        } catch (cause: unknown) {
          error.value = String(cause);
        }
      }
      app.deletionVersion.value++;
      await app.refreshCatalog();
    }
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    working.value = false;
  }
}

async function removeWorkspaceRecord() {
  await app.workspaceService.remove(props.workspace!.id, true);
  workspaceRemoved.value = true;
  const route = app.router.currentRoute.value;
  if (route.name === RouteName.workspace && route.params.name === props.workspace!.name) {
    await app.router.replace({ name: RouteName.workspaceStarter });
  }
}

async function retryWorkspaceRemoval() {
  working.value = true;
  error.value = '';
  try {
    await removeWorkspaceRecord();
    await app.refreshCatalog();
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
      {{ workspace ? t('workspaceDeletion.title', { name: workspace.name })
        : t('worktreeDeletion.title') }}
    </h2>
    <p
      v-if="path"
      class="path"
    >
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
        v-if="!workspace"
        :checks="displayChecks"
      />
      <template v-if="workspace && inspection">
        <p
          v-if="!candidates.length"
          class="muted"
        >
          {{ t('workspaceDeletion.empty') }}
        </p>
        <ul class="workspace-targets">
          <li
            v-for="candidate in candidates"
            :key="candidate.path"
            :style="{ '--depth': candidate.ancestors.length }"
            :data-worktree-path="candidate.path"
          >
            <span
              class="tree-indent"
              aria-hidden="true"
            >
              <span
                v-for="(_, index) in candidate.ancestors"
                :key="index"
                class="tree-guide"
                :style="{ left: `${index * 1.4}em` }"
              />
              <span
                v-if="candidate.ancestors.length"
                class="tree-elbow"
              />
            </span>
            <input
              :id="`delete-${candidate.path}`"
              type="checkbox"
              :value="candidate.path"
              :checked="selected.includes(candidate.path)"
              :disabled="working || !!candidate.error || candidate.shared
                || candidate.ancestors.some((ancestor) => checked.includes(ancestor.path))"
              :aria-label="candidate.name"
              @change="selectCandidate(candidate.path, $event)"
            >
            <v-tooltip
              :attach="dialog ?? undefined"
              :text="candidate.path"
              :max-width="560"
              location="top"
            >
              <template #activator="{ props: activatorProps }">
                <label
                  v-bind="activatorProps"
                  :for="`delete-${candidate.path}`"
                  class="target-name"
                >
                  <strong>{{ candidate.name }}</strong>
                </label>
              </template>
            </v-tooltip>
            <worktree-deletion-status
              :key="`${inspection.token}:${candidate.path}`"
              :path="candidate.path"
              :name="candidate.name"
              :target="candidate.target"
              :references="candidate.references"
              :workspace-id="workspace.id"
              :token="inspection.token"
              :error="candidate.error"
              :inherited-from="candidate.ancestors.find((ancestor) =>
                checked.includes(ancestor.path))?.name"
              :disabled="working"
              :repository-deleted="!!candidate.target?.repositoryDataOwner
                && (pathKey(candidate.target.repositoryDataOwner) === candidate.path
                  || selected.includes(pathKey(candidate.target.repositoryDataOwner)))"
              :attach="dialog ?? undefined"
            />
          </li>
        </ul>
        <p class="warning">
          {{ t('worktreeDeletion.irreversible') }}
        </p>
        <label
          v-if="!projectIds"
          class="remove-workspace-option"
        >
          <input
            v-model="removeWorkspace"
            type="checkbox"
            data-remove-workspace
            :disabled="working || !canRemoveWorkspace"
          >
          {{ t('workspaceDeletion.removeWorkspace') }}
        </label>
      </template>
      <template v-else-if="plan">
        <commit-merge-check
          v-for="target in plan.worktrees.filter((target) =>
            target.state === WorktreeDeletionState.checkout
            && (!target.repositoryDataOwner || target.submoduleParent)
            && target.head && !target.survivingRefs.length)"
          :key="`${plan.token}:${target.path}`"
          :label="plan.worktrees.length > 1
            ? target.path.replaceAll('\\', '/').split('/').at(-1) : undefined"
          :check="(options, signal) => app.workspaceService.checkWorktreeMerge(
            plan!.token, target.path, options, signal)"
          :disabled="working"
        />
        <p class="warning">
          {{ t('worktreeDeletion.irreversible') }}
        </p>
        <p
          v-if="plan.worktrees.some((target) =>
            target.state === WorktreeDeletionState.checkout
            && target.repositoryDataOwner && !target.submoduleParent)"
          class="warning"
        >
          {{ t('worktreeDeletion.repositoryData') }}
        </p>
        <ul
          v-if="plan.worktrees.length > 1"
          :aria-label="t('worktreeDeletion.targets')"
        >
          <li
            v-for="target in plan.worktrees"
            :key="target.path"
          >
            <span class="path">{{ target.path }}</span>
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
      <ol
        v-if="executionRows.length > 1 || workspace"
        class="progress-list execution-targets"
      >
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
        v-if="(executionRows.length === 1 && !workspace) || !progress?.worktreePath || !working"
        class="execution-status"
        :class="executionState"
        role="status"
        aria-live="polite"
      >
        <v-progress-circular
          v-if="working"
          indeterminate
          :size="16"
          :width="2"
          :aria-label="t('worktreeDeletion.deleting')"
        />
        <svg
          v-else
          class="check-icon"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path
            v-if="executionState === PreflightState.ok"
            d="m3 8 3 3 7-8"
          />
          <path
            v-else-if="executionState === PreflightState.warn"
            d="M8 2 1.5 14h13L8 2ZM8 6v4m0 1.5v.5"
          />
          <path
            v-else
            d="m3 3 10 10M13 3 3 13"
          />
        </svg>
        <span>{{ executionSummary }}</span>
      </div>
      <template v-if="executionRows.length > 1">
        <div
          class="execution-summary"
          role="status"
          aria-live="polite"
        >
          {{ t('worktreeDeletion.completedCount', {
            completed, total: executionRows.length,
          }) }}
        </div>
        <v-progress-linear
          :model-value="completed / executionRows.length * 100"
          :height="4"
          rounded
          color="primary"
          :aria-label="t('worktreeDeletion.completedLabel')"
        />
      </template>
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
        v-if="workspace && result?.remaining.length"
        class="ws-button"
        data-retry-workspace
        :disabled="working"
        @click="prepare"
      >
        {{ t('workspaceDeletion.retry') }}
      </button>
      <button
        v-if="canRetryWorkspaceRemoval"
        class="ws-button"
        :disabled="working"
        @click="retryWorkspaceRemoval"
      >
        {{ t('workspaceDeletion.retryRemove') }}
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
        {{ workspace ? t('workspaceDeletion.confirm', { count: selected.length })
          : t('worktreeDeletion.confirm') }}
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
.workspace-targets { list-style: none; padding: 0; margin: 1.5em 0;
  max-height: 48vh; overflow: auto; }
.workspace-targets > li { display: flex; align-items: center; gap: .6em;
  min-height: 2.8em; margin: 0; padding-right: .4em; border-radius: .3em; }
.workspace-targets > li:hover { background: var(--ws-active); }
.workspace-targets input { flex-shrink: 0; margin: 0; width: 1em; height: 1em;
  accent-color: var(--ws-blue); }
.workspace-targets input:disabled { opacity: .5; }
.target-name { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  cursor: pointer; }
.target-name strong { font-size: .9em; font-weight: 500; }
.tree-indent { position: relative; align-self: stretch;
  flex: 0 0 calc(.4em + var(--depth) * 1.4em); }
.tree-guide { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--ws-line); }
.tree-elbow { position: absolute; right: 0; top: 50%; width: .9em; height: 1px;
  background: var(--ws-line); }
.remove-workspace-option { display: flex; gap: .6em; align-items: center; font-size: .9em; }
.check-heading, .execution-status { display: flex; align-items: center; gap: .65em; }
.check-icon { width: 1em; text-align: center; flex-shrink: 0; font-weight: 700; }
.execution .pending { color: #9299a3; }
.execution .in-progress { color: var(--ws-text); }
.execution .ok { color: #25804b; }
.execution .warn { color: #a9750a; }
.execution .error { color: #c13b35; }
.execution { margin: 1em 0 1.5em; }
.execution-targets > li { margin: 1em 0; }
.execution-targets .path { opacity: .8; }
.execution-targets p { margin-bottom: 0; }
.target-step { margin-top: .35em; }
.execution-summary { margin: 1.2em 0 .6em; font-size: .9em; }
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
.warning { color: #a33a27; }
.destructive { background: #ac342b; color: white; }
footer { flex-wrap: wrap; }
</style>
