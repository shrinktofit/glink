<script setup lang="ts">
import { computed } from 'vue';
import { VTooltip } from 'vuetify/components/VTooltip';
import type { GitWorktree } from '@glink/protocol/git';

const props = defineProps<{
  branch: string;
  worktrees: readonly GitWorktree[];
  disabled?: boolean;
}>();
const emit = defineEmits<{
  openWorktree: [path: string];
  deleteBranch: [branch: string];
}>();
// Preserve Git's worktree list order, including its main-worktree-first ordering.
const checkoutWorktree = computed(() => props.worktrees.find((worktree) =>
  worktree.branch === props.branch && !worktree.bare && !worktree.prunable,
));
</script>

<template>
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
          打开检出工作树
        </button>
      </span>
    </template>
  </v-tooltip>
  <hr
    v-if="checkoutWorktree"
    role="separator"
  >
  <button
    role="menuitem"
    :disabled="disabled"
    @click="!disabled && emit('deleteBranch', branch)"
  >
    删除分支…
  </button>
</template>

<style scoped lang="less">
.tooltip-target { display: block; }
</style>
