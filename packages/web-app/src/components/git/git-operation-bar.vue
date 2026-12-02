<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  GitOperationAction,
  GitOperationKind,
  GitOperationPause,
  type GitOperation,
  type WorktreeStatus,
} from '@glink/protocol/git';
import type { GitRepoService } from '../../git/git-repo-service.ts';
import { mergeDraftGuardKey } from '../../git/merge-draft-guard.ts';
import GitActionDialog from './git-action-dialog.vue';

const props = defineProps<{
  repo: GitRepoService;
  operation: GitOperation;
  conflicts: number;
  name?: string;
  disabled?: boolean;
  canAmend?: boolean;
}>();
const emit = defineEmits<{
  changed: [status: WorktreeStatus];
  busy: [value: boolean];
  resolve: [];
  amend: [];
}>();
const { t } = useI18n();
const guard = inject(mergeDraftGuardKey)!;
const working = ref(false);
const progress = ref('');
const error = ref('');
const confirmation = ref<GitOperationAction>();
const editor = ref<{ id: string; message: string }>();
const messageBusy = ref(false);
const lifecycle = new AbortController();
const kind = computed(() => t(`gitOperation.kinds.${props.operation.kind}`));
const blocked = computed(() => guard.dirty.value
  ? t('gitOperation.unsaved')
  : props.operation.continueBlockedReason);
const description = computed(() => props.conflicts
  ? t('gitOperation.conflicts', { count: props.conflicts })
  : props.operation.pause === GitOperationPause.edit
    ? t('gitOperation.editStop')
    : props.operation.pause === GitOperationPause.paused
      ? t('gitOperation.paused')
      : blocked.value ?? t('gitOperation.ready'));

async function run(action: GitOperationAction) {
  if (working.value || props.disabled || !guard.confirmDiscard()) {
    return;
  }
  working.value = true;
  emit('busy', true);
  error.value = '';
  confirmation.value = undefined;
  try {
    const result = await props.repo.gitService.runOperation(props.repo.repoPath, {
      kind: props.operation.kind,
      action,
      fingerprint: props.operation.fingerprint,
    }, (event) => {
      if ('progress' in event) {
        progress.value = event.progress;
      } else if ('edit' in event) {
        editor.value = event.edit;
      }
    }, lifecycle.signal);
    error.value = result.error ?? '';
    emit('changed', result.status);
  } catch (cause) {
    if (lifecycle.signal.aborted) {
      return;
    }
    error.value = cause instanceof Error ? cause.message : String(cause);
    try {
      emit('changed', await props.repo.getWorktreeStatus(lifecycle.signal));
    } catch (refreshError) {
      error.value += '\n' + String(refreshError);
    }
  } finally {
    working.value = false;
    editor.value = undefined;
    emit('busy', false);
  }
}

async function submitMessage(cancel: boolean) {
  if (!editor.value || messageBusy.value) {
    return;
  }
  messageBusy.value = true;
  try {
    await props.repo.gitService.submitOperationMessage({ ...editor.value, cancel });
    editor.value = undefined;
  } catch (cause) {
    error.value = String(cause);
  } finally {
    messageBusy.value = false;
  }
}

onBeforeUnmount(() => lifecycle.abort());
</script>

<template>
  <section
    class="operation-bar"
    :aria-label="t('gitOperation.label')"
    :aria-busy="working"
  >
    <div class="operation-row">
      <svg
        class="operation-icon"
        viewBox="0 0 16 16"
        aria-hidden="true"
      ><path d="M4 13V5a3 3 0 0 1 3-3h5m-3 3 3-3-3-3M1 10l3 3 3-3" /></svg>
      <div class="operation-info">
        <strong>
          <span v-if="name">{{ name }} · </span>{{ kind }}
          <span v-if="operation.branch"> · {{ operation.branch }}</span>
          <span
            v-if="operation.onto"
            :title="operation.onto"
          > → {{ operation.onto.slice(0, 7) }}</span>
        </strong>
        <span>{{ description }}</span>
        <span
          v-if="operation.commit"
          :title="operation.commit"
        >
          {{ t('gitOperation.atCommit', { sha: operation.commit.slice(0, 7) }) }}
        </span>
      </div>
      <span
        v-if="operation.total"
        class="steps"
      >{{ operation.completed ?? 0 }} / {{ operation.total }}</span>
      <button
        v-if="conflicts"
        :disabled="working || disabled"
        @click="emit('resolve')"
      >
        {{ t('gitOperation.resolve') }}
      </button>
      <button
        v-if="operation.pause === GitOperationPause.edit && canAmend"
        :disabled="working || disabled"
        @click="emit('amend')"
      >
        {{ t('git.amend') }}
      </button>
      <button
        class="primary"
        :title="blocked"
        :disabled="working || disabled || !operation.canContinue || !!blocked"
        @click="run(GitOperationAction.continue)"
      >
        {{ working ? t('gitOperation.running') : t('gitOperation.continue', { kind }) }}
      </button>
      <button
        v-if="operation.kind !== GitOperationKind.merge"
        :disabled="working || disabled"
        @click="confirmation = GitOperationAction.skip"
      >
        {{ t('gitOperation.skip') }}
      </button>
      <button
        :disabled="working || disabled"
        @click="confirmation = GitOperationAction.abort"
      >
        {{ t('gitOperation.abort') }}
      </button>
    </div>
    <progress
      v-if="operation.total"
      :value="operation.completed ?? 0"
      :max="operation.total"
    />
    <p
      v-if="working && progress"
      class="progress-output"
      role="status"
    >
      {{ progress }}
    </p>
    <p
      v-if="error"
      class="error"
      role="alert"
    >
      {{ error }}
    </p>
    <git-action-dialog
      v-if="confirmation"
      :title="t(confirmation === GitOperationAction.abort
        ? 'gitOperation.abortTitle' : 'gitOperation.skipTitle', { kind })"
      :working="working"
      @close="confirmation = undefined"
    >
      <p>
        {{ t(confirmation === GitOperationAction.abort
          ? 'gitOperation.abortDescription' : 'gitOperation.skipDescription') }}
      </p>
      <template #actions>
        <button
          class="primary"
          @click="run(confirmation)"
        >
          {{ t('gitOperation.confirm') }}
        </button>
      </template>
    </git-action-dialog>
    <git-action-dialog
      v-if="editor"
      :title="t('gitOperation.editMessage')"
      :working="messageBusy"
      @close="submitMessage(true)"
    >
      <textarea
        v-model="editor.message"
        class="message-editor"
        :aria-label="t('git.commitMessage')"
        spellcheck="false"
        :disabled="messageBusy"
      />
      <template #actions>
        <button
          class="primary"
          :disabled="messageBusy || !editor.message.trim()"
          @click="submitMessage(false)"
        >
          {{ t('gitOperation.continue', { kind }) }}
        </button>
      </template>
    </git-action-dialog>
  </section>
</template>

<style scoped lang="less">
.operation-bar { flex-shrink: 0;
  border-bottom: 1px solid var(--divider);
  background: color-mix(in srgb, #cc951e 7%, var(--surface));
  font-size: .75rem;
  }
.operation-row { display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: .65em;
  padding: .6em .8em;
  }
.operation-icon { width: 16px;
  height: 16px;
  color: #aa7a12;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.2;
  }
.operation-info { display: flex; flex-direction: column; gap: .2em; flex: 1; min-width: 12em; }
.operation-info > span, .steps { color: var(--muted); }
button { padding: .3em .65em;
  border: 1px solid var(--divider);
  border-radius: 4px;
  background: var(--surface);
  }
button:disabled { opacity: .45; }
button:not(:disabled):hover { background: var(--hover); }
button.primary { color: white; background: var(--accent); border-color: var(--accent); }
progress { display: block; width: 100%; height: 2px; border: 0; accent-color: var(--accent); }
.progress-output, .error { padding: .4em .8em;
  max-height: 5em;
  overflow: auto;
  white-space: pre-wrap;
  }
.error { color: var(--error); }
.message-editor { width: 100%;
  min-height: 18em;
  padding: .8em;
  border: 1px solid var(--divider);
  font-family: var(--font-mono);
  resize: vertical;
  }
</style>
