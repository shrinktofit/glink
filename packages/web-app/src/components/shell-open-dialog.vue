<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { ShellTarget, useShellStore } from '../shell/shell-store.ts';

const { t } = useI18n();
const editor = useShellStore();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
onMounted(() => dialog.value!.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    aria-labelledby="shell-dialog-title"
    @cancel.prevent="editor.dismiss()"
  >
    <form @submit.prevent="editor.retry()">
      <h2 id="shell-dialog-title">
        {{ editor.failedTarget === ShellTarget.fileManager
          ? t('shell.openInFileManager', { name: editor.fileManagerName ?? t('shell.fileManager') })
          : t('shell.openInVisualStudioCode') }}
      </h2>
      <p
        v-if="editor.error"
        class="error"
        role="alert"
      >
        {{ editor.error }}
      </p>
      <label v-if="editor.failedTarget === ShellTarget.visualStudioCode">
        {{ t('shell.applicationPath') }}
        <input
          v-model="editor.applicationPath"
          :disabled="editor.busy"
          autofocus
          spellcheck="false"
        >
      </label>
      <p
        v-if="editor.failedTarget === ShellTarget.visualStudioCode"
        class="hint"
      >
        {{ t('shell.applicationPathHint') }}
      </p>
      <footer>
        <button
          type="button"
          class="dialog-button"
          :disabled="editor.busy"
          @click="editor.dismiss()"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          class="dialog-button primary"
          :disabled="editor.busy"
        >
          {{ t('shell.retry') }}
        </button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped lang="less">
dialog { width: min(34rem, calc(100vw - 3rem)); margin: auto; padding: 1.5rem;
  border: 1px solid var(--divider); border-radius: .6rem;
  background: var(--surface); color: var(--text); box-shadow: 0 1rem 4rem #242a3426; }
dialog::backdrop { background: #242a3433; }
form { display: flex; flex-direction: column; gap: 1rem; }
h2 { font-size: 1.1rem; }
label { display: flex; flex-direction: column; gap: .5rem; }
input { width: 100%; padding: .5rem; border: 1px solid var(--divider);
  border-radius: .3rem; font: inherit; }
.error { color: var(--error); white-space: pre-wrap; overflow-wrap: anywhere; }
.hint { color: var(--muted); font-size: .85rem; }
footer { display: flex; justify-content: flex-end; gap: .5rem; }
.dialog-button { border: 1px solid var(--divider); border-radius: .3rem; padding: .4rem .8rem; }
.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
button:disabled { opacity: .5; cursor: default; }
</style>
