<script setup lang="ts">
import { PreflightState } from '@glink/protocol/git';

defineProps<{ state: PreflightState }>();
</script>

<template>
  <v-progress-circular
    v-if="state === PreflightState.inProgress"
    indeterminate
    :size="16"
    :width="2"
    aria-hidden="true"
  />
  <svg
    v-else
    class="preflight-state-icon"
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <circle
      v-if="state === PreflightState.pending"
      cx="8"
      cy="8"
      r="3"
      fill="currentColor"
      stroke="none"
    />
    <template v-else-if="state === PreflightState.note">
      <path
        d="M4 2.5h8a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-4 3v-3a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2Z"
        fill="var(--ws-surface, white)"
      />
      <circle
        v-for="x in [5, 8, 11]"
        :key="x"
        :cx="x"
        cy="7"
        r=".65"
        fill="currentColor"
        stroke="none"
      />
    </template>
    <path
      v-else-if="state === PreflightState.ok"
      d="m3 8 3 3 7-8"
    />
    <path
      v-else-if="state === PreflightState.warn"
      d="M8 2 1.5 14h13L8 2ZM8 6v4m0 1.5v.5"
    />
    <path
      v-else
      d="m3 3 10 10M13 3 3 13"
    />
  </svg>
</template>

<style scoped lang="less">
.preflight-state-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
