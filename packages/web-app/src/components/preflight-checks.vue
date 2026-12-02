<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { PreflightState } from '@glink/protocol/git';

const { t } = useI18n();

defineProps<{
  checks: ReadonlyArray<{
    id: string;
    description: string;
    state: PreflightState;
    detail?: string;
  }>;
}>();
</script>

<template>
  <ol
    class="preflight-checks"
    :aria-label="t('preflight.progress')"
    aria-live="polite"
  >
    <li
      v-for="check in checks"
      :key="check.id"
      :class="check.state"
    >
      <div class="check-heading">
        <v-progress-circular
          v-if="check.state === PreflightState.inProgress"
          indeterminate
          :size="16"
          :width="2"
          :aria-label="t('preflight.checking')"
        />
        <svg
          v-else
          class="check-icon"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <circle
            v-if="check.state === PreflightState.pending"
            cx="8"
            cy="8"
            r="3"
            fill="currentColor"
            stroke="none"
          />
          <path
            v-else-if="check.state === PreflightState.ok"
            d="m3 8 3 3 7-8"
          />
          <path
            v-else-if="check.state === PreflightState.warn"
            d="M8 2 1.5 14h13L8 2ZM8 6v4m0 1.5v.5"
          />
          <path
            v-else
            d="m3 3 10 10M13 3 3 13"
          />
        </svg>
        <span>{{ check.description }}</span>
      </div>
      <p
        v-if="check.detail"
        class="check-detail"
      >
        {{ check.detail }}
      </p>
      <slot
        name="after-check"
        :check="check"
      />
    </li>
  </ol>
</template>

<style scoped lang="less">
.preflight-checks { list-style: none; padding: 0; margin: 1em 0; }
li { margin: .7em 0; }
.check-heading { display: flex; align-items: center; gap: .65em; }
.check-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pending { color: #9299a3; }
.in-progress { color: var(--ws-text); }
.ok { color: #25804b; }
.warn { color: #a9750a; }
.error { color: #c13b35; }
.check-detail {
  margin: .3em 0 0 1.8em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: .9em;
}
</style>
