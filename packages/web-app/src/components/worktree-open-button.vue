<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import { RouteName } from '../router.ts';
import { ShellTarget, useShellStore } from '../shell/shell-store.ts';
import ShellTargetIcon from './shell-target-icon.vue';

const { t } = useI18n();
const route = useRoute();
const shell = useShellStore();
const expanded = ref(false);
const directory = computed(() => route.name === RouteName.worktree
  ? String(route.params.worktreePath)
  : undefined);
const fileManagerName = computed(() => shell.fileManagerName ?? t('shell.fileManager'));
watch(directory, () => {
  expanded.value = false;
});
onMounted(() => {
  void shell.loadInfo();
});

function open(target: ShellTarget) {
  expanded.value = false;
  if (!directory.value) {
    return;
  }
  if (target === ShellTarget.visualStudioCode) {
    void shell.openInVisualStudioCode([directory.value]);
  } else {
    void shell.openInFileManager(directory.value);
  }
}
</script>

<template>
  <div
    v-if="directory"
    class="worktree-open"
    role="group"
    :aria-label="t('shell.openOptions')"
  >
    <button
      type="button"
      class="open-primary"
      :disabled="shell.busy"
      :title="directory"
      @click="open(ShellTarget.visualStudioCode)"
    >
      <shell-target-icon :target="ShellTarget.visualStudioCode" />
      <span>{{ t('shell.openInVisualStudioCode') }}</span>
    </button>
    <v-menu
      v-model="expanded"
      location="bottom end"
      :offset="6"
      :transition="false"
    >
      <template #activator="{ props: activatorProps }">
        <button
          v-bind="activatorProps"
          type="button"
          class="open-options"
          :class="{ expanded }"
          :aria-label="t('shell.openOptions')"
          :disabled="shell.busy"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="m4.5 6.5 3.5 3 3.5-3"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </template>
      <v-list
        class="open-menu"
        role="menu"
        :aria-label="t('shell.openOptions')"
      >
        <button
          type="button"
          role="menuitem"
          :disabled="shell.busy"
          @click="open(ShellTarget.visualStudioCode)"
        >
          <shell-target-icon :target="ShellTarget.visualStudioCode" />
          <span>VS Code</span>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="shell.busy"
          @click="open(ShellTarget.fileManager)"
        >
          <shell-target-icon :target="ShellTarget.fileManager" />
          <span>{{ fileManagerName }}</span>
        </button>
        <div
          v-if="shell.infoError"
          class="info-error"
          role="alert"
        >
          {{ shell.infoError }}
          <button
            type="button"
            @click.stop="shell.loadInfo()"
          >
            {{ t('shell.retry') }}
          </button>
        </div>
      </v-list>
    </v-menu>
  </div>
</template>

<style scoped lang="less">
.worktree-open { display: flex; flex-shrink: 0; align-items: stretch;
  border: 1px solid var(--ws-line); border-radius: .55em;
  background: var(--ws-surface); color: var(--ws-text); overflow: hidden; }
.worktree-open button { min-height: 2.25em; border: 0; border-radius: 0; }
.open-primary { display: flex; align-items: center; gap: .55em; padding: .3em .7em;
  white-space: nowrap; }
.worktree-open .open-options { display: flex; align-items: center; justify-content: center;
  width: 2.2em; border-left: 1px solid var(--ws-line); color: var(--ws-muted); }
.open-options svg { width: 16px; height: 16px; }
.open-options.expanded { background: #f0f1f3; }
.worktree-open button:hover:not(:disabled) { background: #f0f1f3; }
.worktree-open button:disabled { opacity: .5; cursor: default; }
.open-menu { min-width: 220px; padding: 5px; border: 1px solid #e1e3e7;
  border-radius: 10px; background: #fff; color: #252a32;
  box-shadow: 0 8px 24px #242a3418; font: 14px/1.4 var(--font-sans); }
.open-menu > button { display: flex; align-items: center; gap: 10px; width: 100%;
  min-height: 34px; padding: 6px 9px; border: 0; border-radius: 6px;
  text-align: left; background: transparent; color: inherit; }
.open-menu > button:hover:not(:disabled),
.open-menu > button:focus-visible { background: #f2f3f5; outline: none; }
.open-menu > button:disabled { opacity: .5; }
.info-error { padding: .5em; color: var(--error); font-size: .85em; overflow-wrap: anywhere; }
.info-error button { color: var(--accent); padding-left: .5em; }
</style>
