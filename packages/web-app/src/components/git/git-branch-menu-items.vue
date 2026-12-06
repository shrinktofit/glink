<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed } from 'vue';
import { VTooltip } from 'vuetify/components/VTooltip';
import type { GitWorktree } from '@glink/protocol/git';
import OpenInVisualStudioCodeMenuItem from '../open-in-visual-studio-code-menu-item.vue';

const { t } = useI18n();

const props = defineProps<{
  branch: string;
  worktrees: readonly GitWorktree[];
  disabled?: boolean;
}>();
const emit = defineEmits<{
  openWorktree: [path: string];
  deleteBranch: [branch: string];
  pushBranch: [branch: string];
  checkoutBranch: [branch: string];
  openEditor: [];
}>();
// Preserve Git's worktree list order, including its main-worktree-first ordering.
const checkoutWorktree = computed(() => props.worktrees.find((worktree) =>
  worktree.branch === props.branch && !worktree.bare && !worktree.prunable,
));
</script>

<template>
  <button
    role="menuitem"
    :disabled="disabled || !!checkoutWorktree"
    @click="!disabled && !checkoutWorktree && emit('checkoutBranch', branch)"
  >
    {{ t('git.checkoutBranch') }}
  </button>
  <v-tooltip
    v-if="checkoutWorktree"
    :text="checkoutWorktree.path"
    location="end"
  >
    <template #activator="{ props: activatorProps }">
      <span
        v-bind="activatorProps"
        class="tooltip-target"
      >
        <button
          role="menuitem"
          :disabled="disabled"
          @click="!disabled && checkoutWorktree && emit('openWorktree', checkoutWorktree.path)"
        >
          {{ t('git.openCheckedOutWorktree') }}
        </button>
      </span>
    </template>
  </v-tooltip>
  <open-in-visual-studio-code-menu-item
    v-if="checkoutWorktree"
    :directories="[checkoutWorktree.path]"
    :disabled="disabled"
    @invoked="emit('openEditor')"
  />
  <hr
    v-if="checkoutWorktree"
    role="separator"
  >
  <button
    role="menuitem"
    :disabled="disabled"
    @click="!disabled && emit('pushBranch', branch)"
  >
    {{ t('git.pushBranch') }}
  </button>
  <button
    role="menuitem"
    :disabled="disabled"
    @click="!disabled && emit('deleteBranch', branch)"
  >
    {{ t('git.deleteBranch') }}
  </button>
</template>

<style scoped lang="less">
.tooltip-target { display: block; }
</style>
