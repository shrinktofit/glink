<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { ref } from 'vue';
import type { GitCommit, GitWorktree } from '@glink/protocol/git';
import type { GitReferenceLabel } from './git-navigation.js';
import SplitPane from '../split-pane.vue';
import CommitGraph from './commit-graph.vue';
import CommitDetailView from './commit-detail-view.vue';

const { t } = useI18n();

defineProps<{
  refreshKey: number;
  references: GitReferenceLabel[];
  worktrees: readonly GitWorktree[];
  checkoutDisabled: boolean;
  head?: string;
  branch?: string;
}>();
const emit = defineEmits<{
  checkout: [sha: string];
  openWorktree: [path: string];
  deleteBranch: [branch: string];
}>();
const selected = defineModel<string>();
const rows = ref(0.5);

function loaded(commits: GitCommit[]) {
  if (!selected.value && commits.length) {
    selected.value = commits[0].sha;
  }
}
</script>

<template>
  <split-pane
    v-model="rows"
    vertical
    class="history-view"
    :aria-label="t('git.historyLayout')"
  >
    <template #first>
      <commit-graph
        v-model="selected"
        :refresh-key="refreshKey"
        :references="references"
        :worktrees="worktrees"
        :checkout-disabled="checkoutDisabled"
        :head="head"
        :branch="branch"
        @loaded="loaded"
        @checkout="emit('checkout', $event)"
        @open-worktree="emit('openWorktree', $event)"
        @delete-branch="emit('deleteBranch', $event)"
      />
    </template>
    <template #second>
      <commit-detail-view :sha="selected" />
    </template>
  </split-pane>
</template>

<style scoped lang="less">
.commit-graph { height: 100%; }
</style>
