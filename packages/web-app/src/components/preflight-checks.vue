<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { PreflightState } from '@glink/protocol/git';
import PreflightStateIcon from './preflight-state-icon.vue';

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
        <preflight-state-icon :state="check.state" />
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
.pending { color: #9299a3; }
.in-progress { color: var(--ws-text); }
.ok { color: #25804b; }
.note { color: var(--ws-muted); }
.warn { color: #a9750a; }
.error { color: #c13b35; }
.check-detail {
  margin: .3em 0 0 1.8em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: .9em;
}
</style>
