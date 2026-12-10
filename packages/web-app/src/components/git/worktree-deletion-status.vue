<script setup lang="ts">
import { computed, inject, nextTick, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { VMenu } from 'vuetify/components/VMenu';
import {
  CommitMergeStatus,
  PreflightState,
  WorktreeDeletionState,
  type WorktreeDeletionTarget,
  type WorktreeDeletionReference,
} from '@glink/protocol/git';
import { appKey } from '../../app-context.ts';
import PreflightStateIcon from '../preflight-state-icon.vue';
import { useCommitMerge } from './use-commit-merge.ts';

const props = defineProps<{
  path: string;
  name: string;
  target?: WorktreeDeletionTarget;
  references: readonly WorktreeDeletionReference[];
  workspaceId: string;
  token: string;
  error?: string;
  inheritedFrom?: string;
  disabled: boolean;
  repositoryDeleted: boolean;
  attach?: HTMLElement;
}>();
const app = inject(appKey)!;
const { t } = useI18n();
const specifying = ref(false);
const pullRequest = ref('');
const input = useTemplateRef<HTMLInputElement>('input');
const others = computed(() => [...new Set(props.references.filter((reference) =>
  reference.workspaceId !== props.workspaceId).map((reference) => reference.workspaceName))]);
const repositoryWarning = computed(() => props.repositoryDeleted
  && props.target?.state === WorktreeDeletionState.checkout && !props.target.submoduleParent);
const needsMerge = computed(() => !props.error && !others.value.length
  && props.target?.state === WorktreeDeletionState.checkout && !!props.target.head);
const { result, loading, query } = useCommitMerge(
  (options, signal, onUpdate) =>
    app.workspaceService.checkWorktreeMerge(props.token, props.path, options, signal, onUpdate),
  () => props.disabled,
  () => needsMerge.value,
);
const checkStates = computed(() => ({
  references: others.value.length ? PreflightState.error : PreflightState.ok,
  changes: !props.target
    ? PreflightState.error
    : props.target.changes ? PreflightState.warn : PreflightState.ok,
  commit: !props.target
    ? PreflightState.error
    : props.target.state === WorktreeDeletionState.residue
      ? PreflightState.note
      : !props.target.head || result.value?.baseline?.merged
        ? PreflightState.ok
        : loading.value
          ? PreflightState.inProgress
          : result.value?.status === CommitMergeStatus.confirmed
            ? PreflightState.note
            : PreflightState.warn,
}));
const state = computed(() => {
  const states = Object.values(checkStates.value);
  if (props.error) {
    states.push(PreflightState.error);
  }
  if (repositoryWarning.value) {
    states.push(PreflightState.warn);
  }
  return [
    PreflightState.error,
    PreflightState.warn,
    PreflightState.note,
    PreflightState.inProgress,
    PreflightState.ok,
  ]
    .find((severity) => states.includes(severity))!;
});
const commitSummary = computed(() => {
  if (!props.target) {
    return t('workspaceDeletion.unknown');
  }
  if (props.target.state === WorktreeDeletionState.residue) {
    return t('workspaceDeletion.residue');
  }
  if (props.target.state === WorktreeDeletionState.uninitializedSubmodule) {
    return t('workspaceDeletion.uninitializedSubmodule');
  }
  if (!props.target.head) {
    return t('workspaceDeletion.noCommits');
  }
  const baseline = result.value?.baseline;
  const label = baseline?.ref ? referenceLabel(baseline.ref) : undefined;
  if (baseline?.merged) {
    return t('workspaceDeletion.mergedBaseline', { baseline: label });
  }
  if (loading.value) {
    return t('commitMerge.checking');
  }
  if (result.value?.status === CommitMergeStatus.confirmed) {
    const refs = result.value.containingRefs?.length
      ? result.value.containingRefs
      : result.value.pullRequests.flatMap((pull) => pull.retainingRefs);
    const containing = ['refs/heads/main', 'refs/remotes/origin/main']
      .find((reference) => refs.includes(reference)) ?? refs[0];
    const contained = containing
      ? t(result.value.containingRefs?.length
        ? 'workspaceDeletion.included'
        : 'workspaceDeletion.changesIncluded', {
        ref: referenceLabel(containing),
      })
      : t('commitMerge.retained');
    if (!label) {
      return t('workspaceDeletion.retainedNoBaseline', { contained });
    }
    return t(baseline?.commit
      ? 'workspaceDeletion.retainedNotMerged'
      : 'workspaceDeletion.retainedMissingBaseline', {
      contained,
      baseline: label,
    });
  }
  return result.value?.status === CommitMergeStatus.partial
    ? t('commitMerge.partial', { count: result.value.uncovered })
    : label
      ? t(baseline?.commit
        ? 'workspaceDeletion.mergeWarning'
        : 'workspaceDeletion.mergeMissingBaseline', {
        baseline: label,
      })
      : t('workspaceDeletion.mergeNoBaseline');
});

function referenceLabel(reference: string) {
  return reference.replace(/^refs\/(?:heads|remotes|tags)\//, '');
}

async function specify() {
  specifying.value = !specifying.value;
  if (specifying.value) {
    await nextTick();
    input.value?.focus();
  }
}

async function check() {
  await query({ pullRequest: pullRequest.value.trim() || undefined, refresh: true });
  if (result.value?.status === CommitMergeStatus.confirmed) {
    specifying.value = false;
  }
}
</script>

<template>
  <v-menu
    :attach="attach"
    open-on-hover
    open-on-focus
    open-on-click
    :open-delay="100"
    :close-delay="180"
    :close-on-content-click="false"
    :max-width="400"
    location="end center"
    :offset="12"
  >
    <template #activator="{ props: activatorProps }">
      <button
        v-bind="activatorProps"
        type="button"
        class="deletion-health"
        :class="state"
        :aria-label="t('workspaceDeletion.checks', { name })
          + '：' + t(`workspaceDeletion.severity.${state}`)"
        :aria-busy="loading"
        data-worktree-status
      >
        <preflight-state-icon :state="state" />
      </button>
    </template>
    <section
      class="worktree-inspection workspace-theme"
      :aria-label="t('workspaceDeletion.checks', { name })"
    >
      <header>
        <strong>{{ name }}</strong>
        <span class="muted">{{ t('workspaceDeletion.details') }}</span>
      </header>
      <div class="inspection-grid">
        <span class="muted">{{ t('workspaceDeletion.references') }}</span>
        <span
          class="inspection-value"
          :class="checkStates.references"
        >
          <span>{{ others.length ? others.join(', ') : t('workspaceDeletion.none') }}</span>
          <preflight-state-icon :state="checkStates.references" />
        </span>
        <span class="muted">{{ t('workspaceDeletion.changes') }}</span>
        <span
          class="inspection-value"
          :class="checkStates.changes"
        >
          <span>{{ !target ? t('workspaceDeletion.unknown') : target.changes
            ? t('workspaceDeletion.modified') : t('git.clean') }}</span>
          <preflight-state-icon :state="checkStates.changes" />
        </span>
        <span class="muted">{{ t('workspaceDeletion.commit') }}</span>
        <div
          class="inspection-value"
          :class="checkStates.commit"
          :title="result?.detail"
        >
          <div class="commit-status">
            <span>
              {{ commitSummary }}
              <template v-if="result?.baseline?.merged">
                <a
                  v-for="pull in result.pullRequests"
                  :key="pull.id"
                  :href="pull.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ t('workspaceDeletion.pullAnnotation', { id: pull.id }) }}</a>
              </template>
            </span>
            <span
              v-for="pull in result?.baseline?.merged ? [] : result?.pullRequests"
              :key="pull.id"
              class="pull-record"
            >
              <a
                :href="pull.url"
                target="_blank"
                rel="noopener noreferrer"
              >PR #{{ pull.id }}</a>
              <span>{{ pull.retainingRefs.map((reference) =>
                reference.replace(/^refs\/(?:heads|remotes|tags)\//, '')).join(', ') }}</span>
            </span>
          </div>
          <preflight-state-icon :state="checkStates.commit" />
        </div>
        <template v-if="repositoryWarning">
          <span class="muted">{{ t('workspaceDeletion.mainLabel') }}</span>
          <span
            class="inspection-value warn"
            :title="t('worktreeDeletion.repositoryData')"
          >
            <span>{{ t('workspaceDeletion.databaseDeleted') }}</span>
            <preflight-state-icon :state="PreflightState.warn" />
          </span>
        </template>
        <template v-if="error">
          <span class="muted">{{ t('workspaceDeletion.failure') }}</span>
          <span class="inspection-value error">
            <span>{{ error }}</span>
            <preflight-state-icon :state="PreflightState.error" />
          </span>
        </template>
      </div>
      <div
        v-if="needsMerge && !loading && checkStates.commit !== PreflightState.ok"
        class="merge-details"
      >
        <p v-if="result?.reason">
          {{ t(`commitMerge.reasons.${result.reason}`) }}
          <span v-if="result.detail"> · {{ result.detail }}</span>
        </p>
        <div class="merge-actions">
          <button
            type="button"
            :disabled="disabled"
            @click="check"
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
          @submit.prevent="check"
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
            class="ws-button"
            type="submit"
            :disabled="disabled || !pullRequest.trim()"
          >
            {{ t('commitMerge.check') }}
          </button>
        </form>
      </div>
      <p
        v-if="inheritedFrom"
        class="inherited muted"
      >
        {{ t('workspaceDeletion.inherited', { name: inheritedFrom }) }}
      </p>
    </section>
  </v-menu>
  <span
    v-if="loading"
    class="merge-progress muted"
    role="status"
    aria-live="polite"
  >
    <v-progress-circular
      v-if="state !== PreflightState.inProgress"
      indeterminate
      :size="12"
      :width="2"
      aria-hidden="true"
    />
    {{ t('commitMerge.checkingPullRequests') }}
  </span>
</template>

<style scoped lang="less">
.deletion-health { display: inline-flex; align-items: center; justify-content: center;
  flex: 0 0 1.65em; width: 1.65em; height: 1.65em; padding: 0; border: 0;
  border-radius: .35em; background: transparent; font: inherit; cursor: pointer; }
.deletion-health.ok { background: #25804b15; }
.deletion-health.warn { background: #a9750a15; }
.deletion-health.note { background: #70788712; }
.deletion-health.error { background: #c13b3515; }
.ok { color: #25804b; }
.warn { color: #a9750a; }
.error { color: #c13b35; }
.note { color: var(--ws-muted); }
.merge-progress { display: inline-flex; align-items: center; gap: .4em;
  font-size: .8em; white-space: nowrap; }
.worktree-inspection { width: min(25em, calc(100vw - 3em)); padding: 1em;
  border: 1px solid var(--ws-line); border-radius: .55em;
  background: var(--ws-side); color: var(--ws-text); box-shadow: 0 .4em 1.5em #18223420;
  font-size: .85em; }
header { display: flex; justify-content: space-between; gap: 1em; margin-bottom: 1em; }
.inspection-grid { display: grid; grid-template-columns: max-content minmax(0, 1fr);
  align-items: baseline; gap: .75em 1.4em; }
.inspection-grid > :nth-child(even) { text-align: right; overflow-wrap: anywhere; }
.inspection-value { display: flex; justify-content: flex-end; align-items: flex-start; gap: .55em; }
.inspection-value > :first-child { min-width: 0; }
.inspection-value > :last-child { flex-shrink: 0; margin-top: .1em; }
.commit-status, .pull-record { display: flex; flex-direction: column; gap: .35em; }
.commit-status a { color: var(--ws-blue); text-decoration: none; }
.commit-status a:hover { text-decoration: underline; }
.merge-details { margin-top: 1em; overflow-wrap: anywhere; color: var(--ws-muted); }
.merge-details p { margin: 0 0 .6em; }
.merge-actions { display: flex; gap: 1em; }
.merge-actions button { padding: 0; border: 0; background: none;
  color: var(--ws-blue); cursor: pointer; font: inherit; }
.merge-actions button:disabled { opacity: .5; cursor: default; }
form { display: flex; gap: .5em; margin-top: .6em; }
form input { min-width: 0; flex: 1; padding: .4em .5em; border: 1px solid var(--ws-line);
  border-radius: .3em; background: var(--ws-surface); color: var(--ws-text); font: inherit; }
.inherited { border-top: 1px solid var(--ws-line); padding-top: .8em; margin: 1em 0 0; }
</style>
