<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useShellStore } from '../shell/shell-store.ts';

const props = defineProps<{
  directories: readonly string[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ invoked: [] }>();
const { t } = useI18n();
const editor = useShellStore();

function open() {
  if (props.disabled || editor.busy || !props.directories.length) {
    return;
  }
  void editor.openInVisualStudioCode(props.directories);
  emit('invoked');
}
</script>

<template>
  <button
    role="menuitem"
    :disabled="disabled || editor.busy || !directories.length"
    @click="open"
  >
    {{ t('shell.openInVisualStudioCode') }}
  </button>
</template>
