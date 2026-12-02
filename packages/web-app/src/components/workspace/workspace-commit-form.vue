<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, ref, watch } from 'vue';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import { VTooltip } from 'vuetify/components/VTooltip';
import type {
  WorkspaceCommitResult,
  WorkspaceDocument,
  WorkspaceProjectStatus,
} from '@glink/protocol/workspace';
import WorkspaceCommitDialog from './workspace-commit-dialog.vue';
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
const emit = defineEmits<{ submit: [projectIds: string[], message: string, amend: boolean] }>();
const message = ref('');
const description = ref('');
const amend = ref(false);
const menu = ref(false);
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
  if (props.busy || (isAmend && amendBlockedReason.value)) {
    return;
  }
  amend.value = isAmend;
  menu.value = false;
}

watch(amend, (enabled) => {
  const previous = props.statuses.find((status) => status.projectId === props.selected[0]);
  if (enabled && !message.value && previous?.headMessage) {
    const [first, ...rest] = previous.headMessage.split('\n');
    message.value = first;
    description.value = rest.join('\n').trim();
  }
});

function submit() {
  if (!canSubmit.value) {
    return;
  }
  if (projects.value.length > 1) {
    submitted.value = false;
    confirmation.value = { ids: [...props.selected], message: fullMessage.value };
    return;
  }
  emit('submit', eligible.value.map((candidate) => candidate.id), fullMessage.value, amend.value);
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
  emit('submit', ids, confirmation.value.message, false);
}

function clear() {
  message.value = '';
  description.value = '';
  amend.value = false;
  confirmation.value = undefined;
  submitted.value = false;
}

defineExpose({ clear, chooseMode });
</script>

<template>
  <form
    class="workspace-commit"
    @submit.prevent="submit"
  >
    <input
      v-model="message"
      :aria-label="t('workspace.commitMessage')"
      :placeholder="t('git.commitSubject')"
      :disabled="busy"
    >
    <textarea
      v-model="description"
      :aria-label="t('workspace.commitDescription')"
      :placeholder="t('common.description')"
      :disabled="busy"
      rows="2"
      @keydown.ctrl.enter.prevent="submit"
      @keydown.meta.enter.prevent="submit"
    />
    <div class="ws-actions">
      <div class="submit-split">
        <v-tooltip
          :text="blockedReason"
          :disabled="!blockedReason"
          location="top"
        >
          <template #activator="{ props: tooltipProps }">
            <span
              v-bind="tooltipProps"
              class="submit-target"
            >
              <button
                type="submit"
                class="ws-button primary submit-main"
                :disabled="!canSubmit"
              >{{ busy ? t('workspace.committing') : label }}</button>
            </span>
          </template>
        </v-tooltip>
        <v-menu
          v-model="menu"
          location="top end"
          :transition="false"
          content-class="command-menu-overlay"
        >
          <template #activator="{ props: menuProps }">
            <button
              v-bind="menuProps"
              type="button"
              class="ws-button primary mode-toggle"
              :aria-label="t('workspace.commitMode')"
              :disabled="busy"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="m4.5 9.5 3.5-3 3.5 3"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </button>
          </template>
          <v-list
            class="command-menu"
            role="menu"
            :aria-label="t('workspace.commitMode')"
          >
            <button
              type="button"
              role="menuitemradio"
              :aria-checked="!amend"
              @click="chooseMode(false)"
            >
              {{ t('git.commit') }}
            </button>
            <v-tooltip
              :text="amendBlockedReason"
              :disabled="!amendBlockedReason"
              location="top"
            >
              <template #activator="{ props: tooltipProps }">
                <span
                  v-bind="tooltipProps"
                  class="mode-reason"
                  :data-reason="amendBlockedReason"
                >
                  <button
                    type="button"
                    role="menuitemradio"
                    :aria-checked="amend"
                    :disabled="loading || !!amendBlockedReason"
                    @click="chooseMode(true)"
                  >{{ t('git.amend') }}</button>
                </span>
              </template>
            </v-tooltip>
          </v-list>
        </v-menu>
      </div>
    </div>
  </form>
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
.workspace-commit { padding: .8em; border-top: 1px solid var(--ws-line); flex-shrink: 0; }
input, textarea { display: block; width: 100%; margin-bottom: .5em; font-size: .92em; }
textarea { resize: vertical; max-height: 12em; }
.submit-split { display: inline-flex; margin-left: auto; }
.submit-target { display: inline-flex; }
.submit-main { border-radius: .45em 0 0 .45em; min-width: 6em; }
.mode-toggle {
  border-radius: 0 .45em .45em 0;
  border-left: 1px solid #ffffff55;
  padding: .4em .5em;
}
.mode-toggle svg { display: block; width: 16px; height: 16px; }
.mode-reason { display: block; }
.command-menu [aria-checked='true'] { color: var(--accent); background: var(--selected); }
</style>
