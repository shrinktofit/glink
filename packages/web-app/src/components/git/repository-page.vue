<script setup lang="ts">
import { inject } from 'vue';
import { appKey } from '../../app-context.js';
import GitWorktreePanel from './git-worktree-panel.vue';
import { useRecentEntriesStore } from '../../ui-state/recent-entries-store.js';
const app = inject(appKey)!;
const recents = useRecentEntriesStore();
defineProps<{ worktreePath: string }>();
</script>
<template>
  <main class="repository-page">
    <git-worktree-panel
      :metadata-refresh-key="app.deletionVersion.value"
      :worktree-path="worktreePath"
      @ready="recents.recordWorktree($event)"
    />
  </main>
</template>
<style scoped lang="less">
.repository-page {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.repository-page :deep(.repository-view) {
  height: 100%;
}
</style>
