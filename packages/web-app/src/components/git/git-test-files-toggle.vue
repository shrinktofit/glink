<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{ count: number }>();
const hidden = defineModel<boolean>({ required: true });
const { t } = useI18n();
const tooltip = computed(() => hidden.value
  ? t('git.showHiddenTestFiles', { count: props.count }, props.count)
  : t('git.hideTestFiles'));
</script>

<template>
  <v-tooltip
    :text="tooltip"
    location="top"
  >
    <template #activator="{ props: tooltipProps }">
      <button
        v-bind="tooltipProps"
        type="button"
        class="test-files-toggle"
        :aria-label="t('git.hideTestFiles')"
        :aria-pressed="hidden"
        @click="hidden = !hidden"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M10 2v2.343M14 2v6.343M8.5 2h7" />
          <path d="M20 20a2 2 0 0 1-2 2H6a2 2 0 0 1-1.755-2.96l5.227-9.563" />
          <path d="M6.453 15H15M2 2l20 20" />
        </svg>
      </button>
    </template>
  </v-tooltip>
</template>

<style scoped lang="less">
.test-files-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  border-radius: 3px;
  color: var(--muted);
}
.test-files-toggle svg {
  width: 1rem;
  height: 1rem;
}
.test-files-toggle:hover {
  color: var(--text);
  background: var(--hover);
}
.test-files-toggle[aria-pressed='true'] {
  color: var(--accent);
  background: var(--selected);
}
.test-files-toggle:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 1px;
}
</style>
