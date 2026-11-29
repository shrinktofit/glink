<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, ref, watch } from 'vue';
import type { WorkspaceDocument, WorkspaceProjectStatus } from '@glink/protocol/workspace';
import { useWorkspaceCommitFilterStore } from '../../ui-state/workspace-commit-filter-store.js';

const { t } = useI18n();
const props = defineProps<{
  workspace: WorkspaceDocument;
  statuses: WorkspaceProjectStatus[];
  busy: boolean;
  loading: boolean;
}>();
const emit = defineEmits<{ submit: [projectIds: string[], message: string, amend: boolean] }>();
const filter = useWorkspaceCommitFilterStore();
const projectIds = computed(() => props.workspace.projects.map((project) => project.id));
const enabledProjects = computed(() =>
  props.workspace.projects.filter((project) => project.enabled),
);
const enabledIds = computed(() => enabledProjects.value.map((project) => project.id));
const selected = computed({
  get() {
    const excluded = new Set(filter.excluded[props.workspace.id] ?? []);
    return enabledIds.value.filter((id) => !excluded.has(id));
  },
  set(ids: string[]) {
    const included = new Set(ids);
    const excluded = new Set(filter.excluded[props.workspace.id] ?? []);
    for (const id of enabledIds.value) {
      if (included.has(id)) {
        excluded.delete(id);
      } else {
        excluded.add(id);
      }
    }
    filter.excludeProjects(props.workspace.id, projectIds.value.filter((id) => excluded.has(id)));
  },
});
const message = ref('');
const description = ref('');
const showFilter = ref(false);
const amend = ref(false);
watch(enabledIds, (ids) => {
  if (!ids.length) {
    showFilter.value = false;
  }
});
watch(
  [() => props.workspace.id, projectIds],
  ([workspaceId, ids]) => filter.pruneProjects(workspaceId, ids),
  { immediate: true },
);
const eligible = computed(() =>
  props.statuses.filter(
    (status) => selected.value.includes(status.projectId) && status.staged.length,
  ),
);
const projectAmendBlockedReason = computed(() => {
  for (const id of selected.value) {
    const status = props.statuses.find((item) => item.projectId === id);
    const project = props.workspace.projects.find((item) => item.id === id)!;
    if (!status || status.error || !status.head
      || status.baselineCommit !== project.baseline?.commit) {
      return t('workspace.projectWaitingStatus', { name: project.name });
    }
    if (status.amendBlockedReason) {
      return `${project.name}: ${status.amendBlockedReason}`;
    }
  }
  return undefined;
});
const amendSelectionBlockedReason = computed(() =>
  selected.value.length === 1 ? undefined : t('workspace.amendOneProject'),
);
const amendBlockedReason = computed(() =>
  amendSelectionBlockedReason.value ?? projectAmendBlockedReason.value,
);
const commitBlockedReason = computed(() =>
  eligible.value.find((status) => status.commitBlockedReason)?.commitBlockedReason,
);
const canSubmit = computed(() =>
  !props.busy && !props.loading && !!message.value.trim()
  && (amend.value
    ? !amendBlockedReason.value
    : !!eligible.value.length && !commitBlockedReason.value),
);
watch(amendBlockedReason, (reason) => {
  if (reason) {
    amend.value = false;
  }
});
watch(amend, (enabled) => {
  const previous = props.statuses.find((status) => status.projectId === selected.value[0]);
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
  emit(
    'submit',
    selected.value,
    message.value.trim() + (description.value.trim() ? `\n\n${description.value.trim()}` : ''),
    amend.value,
  );
}

function clear() {
  message.value = '';
  description.value = '';
  amend.value = false;
}

defineExpose({ clear });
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
    />
    <div class="ws-actions">
      <div class="filter">
        <button
          type="button"
          class="ws-button"
          :disabled="busy || !enabledProjects.length"
          :aria-expanded="showFilter"
          @click="showFilter = !showFilter"
        >
          {{ t('workspace.projects') }} · {{ selected.length }}/{{ enabledProjects.length }} ▾
        </button>
        <div
          v-if="showFilter"
          class="filter-popover ws-panel"
        >
          <label
            v-for="project in enabledProjects"
            :key="project.id"
            class="ws-check"
          ><input
            v-model="selected"
            type="checkbox"
            :value="project.id"
            :disabled="busy"
          >{{
            project.name
          }}<small class="muted">{{ t('workspace.stagedCount', {
            count: statuses.find((status) => status.projectId === project.id)?.staged.length ?? 0,
          }) }}</small></label>
        </div>
      </div>
      <v-tooltip
        :text="loading ? t('workspace.refreshingStatus') : amendBlockedReason"
        :disabled="!loading && !amendBlockedReason"
        location="top"
      >
        <template #activator="{ props: tooltipProps }">
          <label
            v-bind="tooltipProps"
            class="ws-check amend-option"
          >
            <input
              v-model="amend"
              type="checkbox"
              :disabled="busy || loading || !!amendBlockedReason"
            >{{ t('git.amend') }}
          </label>
        </template>
      </v-tooltip>
      <span class="scope muted">{{
        amend ? t('workspace.toAmend') : t('workspace.toCommit', { count: eligible.length })
      }}</span><button
        class="ws-button primary"
        :disabled="!canSubmit"
        :title="amend ? amendBlockedReason : commitBlockedReason"
      >
        {{ busy ? t('workspace.committing')
          : amend ? t('workspace.amendCommit') : t('workspace.commitWorkspace') }}
      </button>
    </div>
  </form>
</template>
<style scoped lang="less">
.workspace-commit {
  padding: 0.8em;
  border-top: 1px solid var(--ws-line);
  flex-shrink: 0;
}
input:not([type='checkbox']),
textarea {
  display: block;
  width: 100%;
  margin-bottom: 0.5em;
  font-size: 0.92em;
}
textarea {
  resize: vertical;
  max-height: 12em;
}
.filter {
  position: relative;
}
.filter-popover {
  position: absolute;
  bottom: calc(100% + 0.5em);
  left: 0;
  width: 24em;
  max-height: 22em;
  overflow: auto;
  padding: 0.8em;
  z-index: 25;
  box-shadow: 0 0.5em 2em #242a3420;
}
.ws-check {
  padding: 0.3em;
}
small {
  margin-left: auto;
}
.scope {
  margin-left: auto;
  font-size: 0.85em;
}
.amend-option:has(input:disabled) {
  color: var(--ws-muted);
}
</style>
