<script setup lang="ts">
import { RecentEntryKind } from '../ui-state/recent-entries-store.ts';

defineProps<{ kind: RecentEntryKind }>();
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="kind === RecentEntryKind.workspace">
      <path d="m12 3 10 5-10 5L2 8l10-5Z" />
      <path d="m2 12 10 5 10-5M2 16l10 5 10-5" />
    </template>
    <template v-else>
      <path d="M9 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v3" />
      <circle
        cx="15"
        cy="16"
        r="2"
      />
      <path d="M15 18v4m2-6h3v6" />
    </template>
  </svg>
</template>

<style scoped>
svg { width: 16px; height: 16px; flex-shrink: 0; }
</style>
