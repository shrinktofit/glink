<script setup lang="ts">
import { onMounted, useId, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

defineProps<{ title: string; working: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const id = useId();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
onMounted(() => dialog.value!.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    class="git-action-dialog workspace-theme"
    :aria-labelledby="`${id}-title`"
    :aria-busy="working"
    @cancel="working ? $event.preventDefault() : emit('close')"
  >
    <h2 :id="`${id}-title`">
      {{ title }}
    </h2>
    <div class="body">
      <slot />
    </div>
    <footer>
      <button
        type="button"
        :disabled="working"
        @click="emit('close')"
      >
        {{ t('common.cancel') }}
      </button>
      <slot name="actions" />
    </footer>
  </dialog>
</template>

<style scoped lang="less">
.git-action-dialog {
  width: min(580px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 22px 24px 16px;
  border: 1px solid var(--divider);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  overflow: auto;
}
.git-action-dialog::backdrop { background: #18223466; }
h2 { margin: 0 0 16px; font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
.body :deep(.field) { display: grid; gap: 6px; margin: 12px 0; }
.body :deep(label) { font-size: 13px; }
.body :deep(input:not([type='checkbox'])), .body :deep(select) {
  width: 100%;
  min-height: 34px;
  padding: 6px 9px;
  border: 1px solid var(--divider);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
}
.body :deep(.checkbox) { display: flex; gap: 8px; align-items: center; margin: 12px 0; }
.body :deep(.status) { display: flex; gap: 8px; align-items: center; margin: 12px 0; }
.body :deep(.error) { color: var(--error); white-space: pre-wrap; overflow-wrap: anywhere; }
.body :deep(.warning) { color: var(--modified); }
.body :deep(.muted) { color: var(--muted); font-size: 13px; }
.body :deep(p) { margin: 10px 0; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
footer :deep(button) {
  min-height: 32px;
  padding: 5px 12px;
  border: 1px solid var(--divider);
  border-radius: 4px;
  font-size: 13px;
}
footer :deep(button:disabled) { opacity: .5; }
footer :deep(button.primary) {
  border-color: var(--accent);
  background: var(--accent);
  color: white;
}
footer :deep(button.destructive) {
  border-color: var(--error);
  background: var(--error);
  color: white;
}
</style>
