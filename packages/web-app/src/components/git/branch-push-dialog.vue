<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  GitPushUpdateKind,
  type GitPushOptions,
  type GitPushResult,
  type GitRemote,
} from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.ts';

const props = defineProps<{ branch: string; remotes: readonly GitRemote[] }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const { t } = useI18n();
const repo = inject(gitRepoServiceKey)!;
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const id = useId();
const options = ref<GitPushOptions>();
const remote = ref('');
const remoteBranch = ref('');
const setUpstream = ref(false);
const loading = ref(true);
const checking = ref(false);
const working = ref(false);
const plan = ref<GitPushResult>();
const result = ref<GitPushResult>();
const progress = ref('');
const error = ref('');
const lifecycle = new AbortController();
let previewRequest: AbortController | undefined;
let previewTimer: ReturnType<typeof setTimeout> | undefined;

const selectedRemote = computed(() =>
  options.value?.remotes.find((item) => item.name === remote.value));
const suggestions = computed(() => props.remotes.find((item) => item.name === remote.value)
  ?.branches.map((branch) => branch.name.slice(remote.value.length + 1)) ?? []);
const updates = computed(() => (result.value ?? plan.value)?.updates ?? []);
const canPush = computed(() => !!plan.value && !checking.value && !working.value && !result.value);

function schedulePreview(delay = 250) {
  previewRequest?.abort();
  clearTimeout(previewTimer);
  plan.value = undefined;
  error.value = '';
  checking.value = false;
  if (!options.value || !remote.value || !remoteBranch.value || working.value || result.value) {
    return;
  }
  const request = new AbortController();
  previewRequest = request;
  checking.value = true;
  previewTimer = setTimeout(() => {
    void checkTarget(request);
  }, delay);
}

async function checkTarget(request: AbortController) {
  try {
    const prepared = await repo.previewPush({
      branch: props.branch,
      remote: remote.value,
      remoteBranch: remoteBranch.value,
    }, request.signal);
    if (!request.signal.aborted) {
      plan.value = prepared;
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!request.signal.aborted) {
      checking.value = false;
    }
  }
}

async function push() {
  if (!canPush.value) {
    return;
  }
  working.value = true;
  error.value = '';
  progress.value = '';
  try {
    const pushed = await repo.push({
      branch: props.branch,
      remote: remote.value,
      remoteBranch: remoteBranch.value,
      expectedCommit: plan.value!.commit,
      setUpstream: setUpstream.value,
    }, (output) => {
      if (!lifecycle.signal.aborted) {
        progress.value = output.replaceAll('\u001b[K', '').split(/[\r\n]/u).filter(Boolean).at(-1)
          ?? progress.value;
      }
    });
    if (!lifecycle.signal.aborted) {
      result.value = pushed;
    }
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      plan.value = undefined;
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!lifecycle.signal.aborted) {
      working.value = false;
      // A remote or local tracking ref may already have changed before a later failure.
      emit('changed');
    }
  }
}

watch([options, remote, remoteBranch], () => schedulePreview(), { flush: 'sync' });
onMounted(async () => {
  dialog.value!.showModal();
  try {
    const settings = await repo.getPushOptions(props.branch, lifecycle.signal);
    if (!lifecycle.signal.aborted) {
      options.value = settings;
      setUpstream.value = !settings.upstream;
      remote.value = settings.defaultRemote ?? '';
      remoteBranch.value = settings.defaultBranch;
    }
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!lifecycle.signal.aborted) {
      loading.value = false;
    }
  }
});
onUnmounted(() => {
  lifecycle.abort();
  previewRequest?.abort();
  clearTimeout(previewTimer);
});
</script>

<template>
  <dialog
    ref="dialog"
    class="push-dialog"
    :aria-labelledby="`${id}-title`"
    :aria-busy="loading || checking || working"
    @cancel="working ? $event.preventDefault() : emit('close')"
  >
    <h2 :id="`${id}-title`">
      {{ t('branchPush.title', { branch }) }}
    </h2>
    <form
      :id="`${id}-form`"
      @submit.prevent="push"
    >
      <fieldset :disabled="loading || working || !!result">
        <div class="field">
          <label :for="`${id}-remote`">{{ t('git.remote') }}</label>
          <select
            :id="`${id}-remote`"
            v-model="remote"
            required
          >
            <option
              disabled
              value=""
            >
              {{ t('branchPush.chooseRemote') }}
            </option>
            <option
              v-for="entry in options?.remotes"
              :key="entry.name"
              :value="entry.name"
            >
              {{ entry.name }}
            </option>
          </select>
        </div>
        <p
          v-for="url in selectedRemote?.pushUrls"
          :key="url"
          class="remote-url"
        >
          {{ url }}
        </p>
        <div class="field target-field">
          <label :for="`${id}-branch`">{{ t('branchPush.remoteBranch') }}</label>
          <input
            :id="`${id}-branch`"
            v-model="remoteBranch"
            :list="`${id}-branches`"
            autocomplete="off"
            spellcheck="false"
            required
          >
          <datalist :id="`${id}-branches`">
            <option
              v-for="name in suggestions"
              :key="name"
              :value="name"
            />
          </datalist>
        </div>
        <label class="upstream-option">
          <input
            v-model="setUpstream"
            type="checkbox"
          >
          {{ t('branchPush.setUpstream') }}
        </label>
        <p
          v-if="options?.upstream"
          class="upstream"
        >
          {{ t('branchPush.currentUpstream', {
            upstream: `${options.upstream.remote}/${options.upstream.branch}`,
          }) }}
        </p>
      </fieldset>
    </form>
    <div
      class="status-area"
      aria-live="polite"
    >
      <p
        v-if="loading || checking || working"
        class="status"
        role="status"
      >
        <v-progress-circular
          indeterminate
          :size="16"
          :width="2"
        />
        {{ working ? t('branchPush.working') : loading ? t('common.loading')
          : t('branchPush.checking') }}
      </p>
      <p
        v-if="working && progress"
        class="progress-output"
      >
        {{ progress }}
      </p>
      <p
        v-else-if="options && !options.remotes.length"
        class="muted"
      >
        {{ t('branchPush.noRemotes') }}
      </p>
      <ul
        v-if="!working && updates.length"
        class="updates"
      >
        <li
          v-for="(update, index) in updates"
          :key="index"
          :class="{ success: !!result }"
        >
          <span
            v-if="updates.length > 1"
            class="update-url"
          >{{ update.url }}</span>
          <span
            v-if="update.kind === GitPushUpdateKind.fastForward && !result
              && update.commits !== undefined"
          >
            {{ t('branchPush.commitCount', { count: update.commits }, update.commits) }}
          </span>
          <span v-else>{{ t(`branchPush.${result ? 'done' : 'preview'}.${update.kind}`) }}</span>
        </li>
      </ul>
      <p
        v-if="error"
        class="error"
        role="alert"
      >
        {{ error }}
      </p>
    </div>
    <footer>
      <button
        type="button"
        :disabled="working"
        @click="emit('close')"
      >
        {{ result || error ? t('common.close') : t('common.cancel') }}
      </button>
      <button
        v-if="!result"
        type="button"
        :disabled="loading || checking || working || !remote || !remoteBranch"
        @click="schedulePreview(0)"
      >
        {{ t('common.recheck') }}
      </button>
      <button
        v-if="!result"
        class="primary"
        type="submit"
        :form="`${id}-form`"
        :disabled="!canPush"
      >
        {{ t('branchPush.push') }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped lang="less">
.push-dialog {
  width: min(540px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 22px 24px 16px;
  border: 1px solid var(--divider);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  overflow: auto;
}
.push-dialog::backdrop { background: #18223466; }
h2 { margin: 0 0 18px; font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
fieldset { min-width: 0; border: 0; }
.field {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
}
label { font-size: 13px; }
select, input:not([type='checkbox']) {
  width: 100%;
  height: 36px;
  padding: 6px 9px;
  border: 1px solid var(--divider);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
}
.target-field { margin-top: 12px; }
.remote-url, .upstream {
  margin: 5px 0 0 102px;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.upstream-option { display: flex; align-items: center; gap: 7px; margin: 16px 0 0 102px; }
.upstream-option input { accent-color: var(--accent); }
.status-area { min-height: 48px; margin-top: 18px; font-size: 13px; }
.status { display: flex; align-items: center; gap: 8px; }
.muted, .progress-output { color: var(--muted); }
.progress-output { margin-top: 6px; font: 12px/1.5 var(--font-mono); overflow-wrap: anywhere; }
.updates { display: grid; gap: 8px; padding: 0; list-style: none; }
.update-url { display: block; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.success { color: var(--added); }
.error { color: var(--error); white-space: pre-wrap; overflow-wrap: anywhere; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
button {
  min-height: 32px;
  padding: 5px 12px;
  border: 1px solid var(--divider);
  border-radius: 4px;
  font-size: 13px;
}
button:hover:not(:disabled) { background: var(--hover); }
button.primary { border-color: var(--accent); background: var(--accent); color: white; }
button.primary:hover:not(:disabled) { filter: brightness(.95); }
button:disabled, fieldset:disabled { opacity: .6; }
@media (max-width: 430px) {
  .push-dialog { padding: 18px; }
  .field { grid-template-columns: 76px minmax(0, 1fr); gap: 8px; }
  .remote-url, .upstream, .upstream-option { margin-left: 84px; }
}
</style>
