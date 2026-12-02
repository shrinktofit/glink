<script setup lang="ts">
import { computed, onMounted, ref, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VTooltip } from 'vuetify/components/VTooltip';
import { canCommitCandidate, type WorkspaceCommitCandidate } from './workspace-commit.ts';

const props = defineProps<{
  candidates: readonly WorkspaceCommitCandidate[];
  busy: boolean;
  loading: boolean;
  error?: string;
}>();
const emit = defineEmits<{ close: []; confirm: [ids: string[]] }>();
const { t } = useI18n();
const id = useId();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const checked = ref(props.candidates.filter(canCommitCandidate).map((candidate) => candidate.id));
const selected = computed(() => props.candidates.filter((candidate) =>
  checked.value.includes(candidate.id) && canCommitCandidate(candidate)));
const label = computed(() => selected.value.length > 1
  ? t('workspace.commitCount', { count: selected.value.length })
  : t('git.commit'));
const canSubmit = computed(() => !props.busy && !props.loading && selected.value.length > 0);

watch(() => props.candidates, (candidates) => {
  const available = new Set(candidates.filter(canCommitCandidate).map((candidate) => candidate.id));
  checked.value = checked.value.filter((projectId) => available.has(projectId));
});

function confirm() {
  if (canSubmit.value) {
    emit('confirm', selected.value.map((candidate) => candidate.id));
  }
}

onMounted(() => dialog.value!.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    class="commit-confirmation"
    :aria-labelledby="`${id}-title`"
    :aria-busy="busy"
    @cancel="busy ? $event.preventDefault() : emit('close')"
  >
    <h2 :id="`${id}-title`">
      {{ t('workspace.commitProjects') }}
    </h2>
    <div class="project-list">
      <div
        v-for="candidate in candidates"
        :key="candidate.id"
        class="project-row"
        :class="{ unavailable: !canCommitCandidate(candidate) }"
      >
        <label>
          <input
            v-model="checked"
            type="checkbox"
            :value="candidate.id"
            :disabled="busy || loading || !canCommitCandidate(candidate)"
          >
          <span class="project-name">{{ candidate.name }}</span>
        </label>
        <small>{{ candidate.completed ? t('workspace.projectCommitted')
          : candidate.empty ? t('git.noStaged')
            : t('workspace.stagedCount', { count: candidate.stagedCount }) }}</small>
        <v-tooltip
          v-if="candidate.blockedReason"
          :text="candidate.blockedReason"
          :attach="dialog ?? undefined"
          :max-width="360"
          location="top"
        >
          <template #activator="{ props: tooltipProps }">
            <span
              v-bind="tooltipProps"
              class="blocked-icon"
              role="img"
              tabindex="0"
              :aria-label="candidate.blockedReason"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  stroke="currentColor"
                  stroke-width="1.3"
                />
                <path
                  d="M8 4.5v4"
                  stroke="currentColor"
                  stroke-width="1.5"
                />
                <circle
                  cx="8"
                  cy="11"
                  r=".8"
                  fill="currentColor"
                />
              </svg>
            </span>
          </template>
        </v-tooltip>
      </div>
    </div>
    <p
      v-if="error"
      class="commit-error"
      role="alert"
    >
      {{ error }}
    </p>
    <footer>
      <button
        type="button"
        class="ws-button"
        data-cancel
        :disabled="busy"
        @click="emit('close')"
      >
        {{ t('common.cancel') }}
      </button>
      <button
        type="button"
        class="ws-button primary"
        :disabled="!canSubmit"
        @click="confirm"
      >
        {{ busy ? t('workspace.committing') : label }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped lang="less">
.commit-confirmation {
  width: min(440px, calc(100vw - 32px));
  padding: 20px;
  overflow: visible;
}
.project-list {
  margin: 16px 0;
  max-height: 50dvh;
  overflow-y: auto;
}
.project-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  border-bottom: 1px solid var(--ws-line);
}
.project-row:last-child { border-bottom: 0; }
label { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; }
.project-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
small { color: var(--ws-muted); white-space: nowrap; }
.unavailable label { color: var(--ws-muted); }
.blocked-icon { display: inline-flex; color: var(--ws-orange); flex-shrink: 0; }
.blocked-icon svg { width: 16px; height: 16px; }
.commit-error { color: var(--ws-red); white-space: pre-wrap; overflow-wrap: anywhere; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
