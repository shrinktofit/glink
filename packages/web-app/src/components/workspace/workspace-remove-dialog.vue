<script setup lang="ts">
import { inject, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { appKey } from '../../app-context.ts';
import { RouteName } from '../../router.ts';

const props = defineProps<{ workspace: { id: string; name: string } }>();
const emit = defineEmits<{ close: [] }>();
const app = inject(appKey)!;
const { t } = useI18n();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const busy = ref(false);
const error = ref('');
watch(dialog, (value) => value?.showModal());

async function remove() {
  busy.value = true;
  error.value = '';
  try {
    await app.workspaceService.remove(props.workspace.id);
    await app.refreshCatalog();
    const route = app.router.currentRoute.value;
    if (route.name === RouteName.workspace && route.params.name === props.workspace.name) {
      await app.router.replace({ name: RouteName.workspaceStarter });
    }
    emit('close');
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    aria-labelledby="workspace-remove-title"
    @cancel="busy ? $event.preventDefault() : emit('close')"
  >
    <form @submit.prevent="remove">
      <h2 id="workspace-remove-title">
        {{ t('workspace.removeTitle', { name: workspace.name }) }}
      </h2>
      <p class="remove-note muted">
        {{ t('workspace.removeHint') }}
      </p>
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
          :disabled="busy"
          @click="emit('close')"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          class="ws-button"
          :disabled="busy"
        >
          {{ t('common.remove') }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped lang="less">
.remove-note { padding: 1.5em 0; }
</style>
