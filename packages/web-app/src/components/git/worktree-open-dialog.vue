<script setup lang="ts">
import { onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { RouteName } from '../../router.ts';

const { t } = useI18n();
const router = useRouter();
const open = defineModel<boolean>({ required: true });
const path = ref('');
const error = ref('');
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const titleId = useId();

watch([open, dialog], ([visible, element]) => {
  if (!element) {
    return;
  }
  if (visible && !element.open) {
    path.value = '';
    error.value = '';
    element.showModal();
  } else if (!visible && element.open) {
    element.close();
  }
}, { flush: 'post' });
onBeforeUnmount(() => dialog.value?.close());

async function submit() {
  const worktreePath = path.value.trim().replaceAll('\\', '/');
  if (!worktreePath.startsWith('/') && !/^[a-z]:\//i.test(worktreePath)) {
    error.value = t('starter.requireAbsolutePath');
    return;
  }
  try {
    await router.push({ name: RouteName.worktree, params: { worktreePath } });
    open.value = false;
  } catch (cause: unknown) {
    error.value = String(cause);
  }
}
</script>

<template>
  <div class="worktree-open-overlay workspace-theme">
    <dialog
      ref="dialog"
      :aria-labelledby="titleId"
      @cancel.prevent="open = false"
      @close="open = false"
    >
      <form @submit.prevent="submit">
        <h2 :id="titleId">
          {{ t('git.openWorktree') }}
        </h2>
        <label class="ws-field">{{ t('git.worktreeDirectory') }}
          <input
            v-model="path"
            required
            autofocus
            autocomplete="off"
            :spellcheck="false"
            :placeholder="t('starter.absolutePath')"
            @input="error = ''"
          >
        </label>
        <p
          v-if="error"
          class="ws-error"
          role="alert"
        >
          {{ error }}
        </p>
        <div class="ws-actions">
          <button
            type="button"
            class="ws-button"
            @click="open = false"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="ws-button primary"
            :disabled="!path.trim()"
          >
            {{ t('common.open') }}
          </button>
        </div>
      </form>
    </dialog>
  </div>
</template>

<style scoped lang="less">
.worktree-open-overlay { display: contents; }
form {
  display: flex;
  flex-direction: column;
  gap: 1em;
}
</style>
