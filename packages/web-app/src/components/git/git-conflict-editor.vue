<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { createMergeEditor, type MergeEditorSession } from '@glink/merge-editor';
import '@glink/merge-editor/style.css';
import '../../monaco-setup.js';
import { GitConflictChoice, type ChangesSnapshot, type GitConflictDiff } from '@glink/protocol/git';
import type { GitRepoService } from '../../git/git-repo-service.ts';
import { mergeDraftGuardKey } from '../../git/merge-draft-guard.ts';

const props = defineProps<{
  repo: GitRepoService;
  path: string;
  conflict: GitConflictDiff;
  disabled?: boolean;
}>();
const emit = defineEmits<{ changed: [snapshot: ChangesSnapshot] }>();
const { t } = useI18n();
const guard = inject(mergeDraftGuardKey)!;
const container = useTemplateRef<HTMLElement>('container');
const ready = ref(false);
const dirty = ref(false);
const remaining = ref(0);
const saving = ref(false);
const error = ref('');
const externalChange = ref(false);
const lifecycle = new AbortController();
const submodule = computed(() => Object.values(props.conflict.versions)
  .some((value) => typeof value === 'object' && value?.mode === '160000'));
let session: MergeEditorSession | undefined;
let fingerprint = props.conflict.fingerprint;

function update() {
  dirty.value = session?.dirty ?? false;
  remaining.value = session?.remainingConflicts ?? 0;
  guard.dirty.value = dirty.value;
}

async function open() {
  session?.dispose();
  ready.value = false;
  if (!props.conflict.text || !container.value) {
    return;
  }
  const extension = props.path.split('.').at(-1)?.toLowerCase();
  const languages: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    css: 'css',
    html: 'html',
  };
  const conflict = props.conflict;
  const currentSession = createMergeEditor(container.value, {
    base: conflict.base,
    incoming: {
      content: conflict.incoming,
      title: t('mergeEditor.incoming'),
      description: conflict.incomingRevision?.sha.slice(0, 7),
      detail: conflict.incomingRevision?.subject,
    },
    current: {
      content: conflict.current,
      title: t('mergeEditor.current'),
      description: conflict.currentRevision?.sha.slice(0, 7),
      detail: conflict.currentRevision?.subject,
    },
    result: conflict.result,
    resetResult: conflict.unmodifiedMergeResult,
    path: props.path,
    language: languages[extension ?? ''] ?? 'plaintext',
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
  });
  session = currentSession;
  currentSession.onChange(update, lifecycle.signal);
  try {
    await currentSession.ready;
    if (lifecycle.signal.aborted || session !== currentSession) {
      return;
    }
    ready.value = true;
    update();
  } catch (cause) {
    if (!lifecycle.signal.aborted) {
      error.value = String(cause);
    }
  }
}

async function save(stage: boolean, choice?: GitConflictChoice) {
  if (saving.value || props.disabled || externalChange.value) {
    return;
  }
  saving.value = guard.saving.value = true;
  session?.setReadOnly(true);
  error.value = '';
  try {
    const content = choice === undefined ? await session!.valueWithConflictMarkers() : undefined;
    const snapshot = await props.repo.gitService.saveConflict(props.repo.repoPath, {
      path: props.path,
      fingerprint,
      stage,
      ...(choice !== undefined
        ? { choice }
        : { content }),
    });
    if (lifecycle.signal.aborted) {
      return;
    }
    session?.markSaved();
    update();
    // Saving keeps the unmerged index entries until the user explicitly marks the file resolved.
    if (!stage) {
      const latest = await props.repo.getFileDiff(props.path, false, lifecycle.signal);
      if (latest.conflict && latest.conflict.result === content) {
        fingerprint = latest.conflict.fingerprint;
      } else {
        externalChange.value = true;
      }
    }
    emit('changed', snapshot);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    saving.value = guard.saving.value = false;
    if (!lifecycle.signal.aborted) {
      session?.setReadOnly(false);
    }
  }
}

async function reload() {
  if (!guard.confirmDiscard()) {
    return;
  }
  saving.value = guard.saving.value = true;
  session?.setReadOnly(true);
  try {
    const snapshot = await props.repo.getWorktreeStatus(lifecycle.signal);
    dirty.value = false;
    guard.dirty.value = false;
    fingerprint = '';
    externalChange.value = false;
    error.value = '';
    emit('changed', snapshot);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
    update();
  } finally {
    saving.value = guard.saving.value = false;
    if (!lifecycle.signal.aborted) {
      session?.setReadOnly(false);
    }
  }
}

watch(() => props.conflict, async (conflict) => {
  if (conflict.fingerprint === fingerprint) {
    return;
  }
  if (dirty.value || saving.value) {
    externalChange.value = true;
    return;
  }
  fingerprint = conflict.fingerprint;
  externalChange.value = false;
  await open();
});
onMounted(open);
onBeforeUnmount(() => {
  lifecycle.abort();
  session?.dispose();
  guard.dirty.value = false;
});
</script>

<template>
  <div
    class="conflict-editor"
    :aria-label="t('mergeEditor.title')"
  >
    <header class="merge-toolbar">
      <strong>{{ t('mergeEditor.title') }}</strong>
      <span
        v-if="conflict.text && ready"
        class="remaining"
        role="status"
      >
        {{ remaining
          ? t('mergeEditor.remaining', { count: remaining }) : t('mergeEditor.allHandled') }}
        <span v-if="dirty"> · {{ t('mergeEditor.unsaved') }}</span>
      </span>
      <span class="spacer" />
      <button
        v-if="conflict.text"
        :disabled="!ready || !remaining"
        @click="session?.nextConflict()"
      >
        {{ t('mergeEditor.next') }}
      </button>
      <button
        v-if="conflict.text"
        :disabled="!ready || !dirty || saving || disabled || externalChange"
        @click="save(false)"
      >
        {{ t('mergeEditor.save') }}
      </button>
      <button
        v-if="conflict.text"
        class="primary"
        :disabled="!ready || remaining > 0 || saving || disabled || externalChange"
        @click="save(true)"
      >
        {{ saving ? t('mergeEditor.saving') : t('mergeEditor.complete') }}
      </button>
    </header>
    <p
      v-if="externalChange"
      class="notice"
      role="alert"
    >
      {{ t('mergeEditor.externalChange') }}
    </p>
    <p
      v-if="error"
      class="error"
      role="alert"
    >
      {{ error }} <button
        :disabled="saving"
        @click="reload"
      >
        {{ t('mergeEditor.reload') }}
      </button>
    </p>
    <div
      v-if="conflict.text"
      ref="container"
      class="merge-container"
      :inert="saving || disabled"
    />
    <div
      v-else
      class="non-text"
    >
      <p>{{ conflict.reason ?? t('mergeEditor.nonText') }}</p>
      <div
        v-if="!submodule"
        class="version-choices"
      >
        <button
          :disabled="saving || disabled"
          @click="save(true, GitConflictChoice.incoming)"
        >
          {{ conflict.versions.incoming
            ? t('mergeEditor.keepIncoming') : t('mergeEditor.acceptIncomingDeletion') }}
        </button>
        <button
          :disabled="saving || disabled"
          @click="save(true, GitConflictChoice.current)"
        >
          {{ conflict.versions.current
            ? t('mergeEditor.keepCurrent') : t('mergeEditor.acceptCurrentDeletion') }}
        </button>
      </div>
    </div>
    <footer v-if="conflict.text && (!conflict.versions.current || !conflict.versions.incoming)">
      <span>{{ t('mergeEditor.deletedVersion') }}</span>
      <button
        :disabled="saving || disabled"
        @click="save(true, GitConflictChoice.delete)"
      >
        {{ t('mergeEditor.acceptDeletion') }}
      </button>
    </footer>
  </div>
</template>

<style scoped lang="less">
.conflict-editor { display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; }
.merge-toolbar { display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: .55em;
  padding: .5em .7em;
  border-bottom: 1px solid var(--divider);
  font-size: .75rem;
  }
.remaining { color: var(--muted); }
.spacer { flex: 1; }
button { padding: .3em .65em;
  border: 1px solid var(--divider);
  border-radius: 4px;
  background: var(--surface);
  }
button:disabled { opacity: .45; }
button:not(:disabled):hover { background: var(--hover); }
button.primary { color: #fff; background: var(--accent); border-color: var(--accent); }
.merge-container { position: relative; flex: 1; min-height: 0; }
.notice, .error { padding: .5em .8em; font-size: .8rem; white-space: pre-wrap; }
.notice { color: #9c6a14; background: #d29d1e12; }
.error { color: var(--error); }
.non-text { display: grid;
  place-content: center;
  flex: 1;
  gap: 1em;
  padding: 2em;
  font-size: .85rem;
  }
.version-choices { display: flex; justify-content: center; gap: 1em; }
footer { display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 1em;
  padding: .5em;
  border-top: 1px solid var(--divider);
  font-size: .75rem;
  }
</style>
