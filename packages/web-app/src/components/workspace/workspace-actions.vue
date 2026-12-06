<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import WorktreeDeleteDialog from '../git/worktree-delete-dialog.vue';
import WorkspaceRemoveDialog from './workspace-remove-dialog.vue';

const props = defineProps<{
  workspace: { id: string; name: string };
  disabled?: boolean;
}>();
const { t } = useI18n();
const menu = ref(false);
const position = ref<[number, number]>();
const deleting = ref(false);
const removing = ref(false);
watch(menu, (opened) => {
  if (!opened) {
    position.value = undefined;
  }
});

function openContext(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  if (!props.disabled) {
    position.value = [event.clientX, event.clientY];
    menu.value = true;
  }
}

function openRemoval() {
  menu.value = false;
  removing.value = true;
}
</script>

<template>
  <v-menu
    v-model="menu"
    :target="position"
    location="bottom end"
    :transition="false"
    content-class="command-menu-overlay"
  >
    <template #activator="{ props: menuProps }">
      <slot
        name="activator"
        :props="menuProps"
        :open-context="openContext"
        :remove-workspace="openRemoval"
      >
        <button
          v-bind="menuProps"
          class="ws-icon workspace-actions-trigger"
          :disabled="disabled"
          :aria-label="t('workspaceDeletion.actions')"
          @contextmenu="openContext"
        >
          <svg
            viewBox="0 0 16 16"
            fill="currentColor"
            aria-hidden="true"
          >
            <circle
              cx="3"
              cy="8"
              r="1.3"
            />
            <circle
              cx="8"
              cy="8"
              r="1.3"
            />
            <circle
              cx="13"
              cy="8"
              r="1.3"
            />
          </svg>
        </button>
      </slot>
    </template>
    <v-list
      class="command-menu"
      role="menu"
      :aria-label="t('workspaceDeletion.actions')"
    >
      <button
        role="menuitem"
        :disabled="disabled"
        @click="deleting = true; menu = false"
      >
        {{ t('workspaceDeletion.action') }}
      </button>
      <button
        role="menuitem"
        class="danger"
        :disabled="disabled"
        @click="openRemoval"
      >
        {{ t('workspace.removeAction') }}
      </button>
    </v-list>
  </v-menu>
  <worktree-delete-dialog
    v-if="deleting"
    :workspace="workspace"
    @close="deleting = false"
  />
  <workspace-remove-dialog
    v-if="removing"
    :workspace="workspace"
    @close="removing = false"
  />
</template>

<style scoped lang="less">
.workspace-actions-trigger { flex-shrink: 0; }
svg { width: 16px; height: 16px; display: block; }
</style>
