<script setup lang="ts">
import { ShellTarget } from '../shell/shell-store.ts';

defineProps<{ target: ShellTarget }>();
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    class="shell-target-icon"
  >
    <template v-if="target === ShellTarget.visualStudioCode">
      <path
        fill="#007acc"
        fill-rule="evenodd"
        d="M17 1.5 7.2 9.3 2.8 6 1 7v10l1.8 1 4.4-3.3 9.8 7.8 6-2.5V4z
          M5 12l-2 1.8v-3.6zm12 5.2L9.8 12 17 6.8z"
      />
      <path
        fill="#1f9cf0"
        d="M17 1.5 23 4v16l-6 2.5V1.5Z"
      />
    </template>
    <template v-else>
      <path
        fill="#e6a51a"
        d="M2 5a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v3H2z"
      />
      <path
        fill="#ffd55c"
        d="M2 8h20v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"
      />
      <path
        fill="#fff1b7"
        d="M3 9h18v2H3z"
      />
      <rect
        x="9"
        y="12"
        width="11"
        height="9"
        rx="1"
        fill="#1688c9"
      />
      <path
        fill="#e9f7ff"
        d="M10.5 13.5h8v1h-8zm0 2h3v4h-3z"
      />
    </template>
  </svg>
</template>

<style scoped lang="less">
.shell-target-icon { width: 20px; height: 20px; flex-shrink: 0; }
</style>
