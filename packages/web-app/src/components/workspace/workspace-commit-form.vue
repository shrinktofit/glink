<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, ref, useTemplateRef } from 'vue';
import type { GitCommitInput } from '@glink/protocol/git';
import type {
  WorkspaceCommitResult,
  WorkspaceDocument,
  WorkspaceProjectStatus,
} from '@glink/protocol/workspace';
import WorkspaceCommitDialog from './workspace-commit-dialog.vue';
import GitCommitForm from '../git/git-commit-form.vue';
import { canCommitCandidate, workspaceCommitCandidates } from './workspace-commit.ts';

const { t } = useI18n();
const props = defineProps<{
  workspace: WorkspaceDocument;
  statuses: WorkspaceProjectStatus[];
  selected: readonly string[];
  busy: boolean;
  loading: boolean;
  result?: WorkspaceCommitResult;
  error?: string;
}>();
const emit = defineEmits<{ submit: [projectIds: string[], input: GitCommitInput] }>();
const message = ref('');
const description = ref('');
const amend = ref(false);
const commitForm = useTemplateRef<InstanceType<typeof GitCommitForm>>('commit-form');
const confirmation = ref<{ ids: string[]; message: string }>();
const submitted = ref(false);
const fullMessage = computed(() => message.value.trim()
  + (description.value.trim() ? `\n\n${description.value.trim()}` : ''));
const projects = computed(() => props.workspace.projects.filter((project) =>
  props.selected.includes(project.id)));

function candidatesFor(ids: readonly string[], isAmend: boolean, text: string) {
  return workspaceCommitCandidates(
    props.workspace.projects.filter((project) => ids.includes(project.id)),
    props.statuses,
    isAmend,
    text,
    t('workspace.waitingStatus'),
    t('workspace.disabled'),
  );
}

const candidates = computed(() => candidatesFor(props.selected, amend.value, fullMessage.value));
const eligible = computed(() => candidates.value.filter(canCommitCandidate));
const amendBlockedReason = computed(() => {
  if (projects.value.length !== 1) {
    return t('workspace.amendOneProject');
  }
  return candidatesFor(props.selected, true, fullMessage.value)[0]?.blockedReason;
});
const blockedReason = computed(() => props.loading
  ? t('workspace.refreshingStatus')
  : amend.value
    ? amendBlockedReason.value
    : projects.value.length === 1 ? candidates.value[0]?.blockedReason : undefined);
const label = computed(() => amend.value
  ? t('git.amend')
  : eligible.value.length > 1
    ? t('workspace.commitCount', { count: eligible.value.length })
    : t('git.commit'));
const previousMessage = computed(() => projects.value.length === 1
  ? props.statuses.find((status) => status.projectId === projects.value[0].id)?.headMessage
  : undefined);
const hasStagedChanges = computed(() => candidates.value.some((candidate) =>
  candidate.stagedCount > 0 && !candidate.blockedReason));
const canSubmit = computed(() => !props.busy && !props.loading && !!message.value.trim()
  && !blockedReason.value && eligible.value.length > 0);
const confirmationCandidates = computed(() => {
  if (!confirmation.value) {
    return [];
  }
  const completed = new Set(submitted.value
    ? props.result?.committed.map((entry) => entry.projectId)
    : []);
  return candidatesFor(confirmation.value.ids, false, confirmation.value.message)
    .map((candidate) => ({ ...candidate, completed: completed.has(candidate.id) }));
});
const submissionError = computed(() => {
  if (!submitted.value) {
    return undefined;
  }
  const failed = props.result?.failed;
  return failed
    ? `${props.workspace.projects.find((project) => project.id === failed.projectId)?.name}: ${failed.error}`
    : props.error;
});

function chooseMode(isAmend: boolean) {
  commitForm.value!.chooseMode(isAmend);
}

function submit(input: GitCommitInput) {
  if (props.busy || props.loading) {
    return;
  }
  if (input.noEdit) {
    emit('submit', projects.value.map((project) => project.id), input);
    return;
  }
  if (!canSubmit.value) {
    return;
  }
  if (projects.value.length > 1) {
    submitted.value = false;
    confirmation.value = { ids: [...props.selected], message: input.message };
    return;
  }
  emit('submit', eligible.value.map((candidate) => candidate.id), input);
}

function confirm(ids: string[]) {
  if (props.busy || props.loading || !confirmation.value || !ids.length) {
    return;
  }
  const available = new Set(confirmationCandidates.value.filter(canCommitCandidate)
    .map((candidate) => candidate.id));
  if (!ids.every((id) => available.has(id))) {
    return;
  }
  submitted.value = true;
  emit('submit', ids, { message: confirmation.value.message, amend: false });
}

function finishSubmission(keepDraft = false) {
  commitForm.value!.finishSubmission(keepDraft);
  confirmation.value = undefined;
  submitted.value = false;
}

defineExpose({ finishSubmission, chooseMode });
</script>

<template>
  <git-commit-form
    ref="commit-form"
    v-model:summary="message"
    v-model:description="description"
    v-model:amend="amend"
    class="workspace-commit"
    :busy="busy"
    :loading="loading"
    :has-staged-changes="hasStagedChanges"
    :submit-disabled="!canSubmit"
    :previous-message="previousMessage"
    :commit-blocked-reason="blockedReason"
    :amend-blocked-reason="amendBlockedReason"
    :commit-label="label"
    :summary-label="t('workspace.commitMessage')"
    :description-label="t('workspace.commitDescription')"
    @submit="submit"
  />
  <workspace-commit-dialog
    v-if="confirmation"
    :candidates="confirmationCandidates"
    :busy="busy"
    :loading="loading"
    :error="submissionError"
    @close="confirmation = undefined"
    @confirm="confirm"
  />
</template>

<style scoped lang="less">
.commit-form.workspace-commit { padding: .8em; border-top: 1px solid var(--ws-line);
  flex-shrink: 0; height: auto; }
form.commit-form.workspace-commit :deep(textarea) {
  resize: vertical; max-height: 12em; min-height: 3em;
}
</style>
