<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VTooltip } from 'vuetify/components/VTooltip';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';

const props = defineProps<{ count: number; stageCount: number; stageDisabled?: boolean }>();
const hidden = defineModel<boolean>({ required: true });
const emit = defineEmits<{ stage: [] }>();
const { t } = useI18n();
const context = ref<{ x: number; y: number }>();
const tooltip = computed(() => hidden.value
  ? t('git.showHiddenTestFiles', { count: props.count }, props.count)
  : t('git.hideTestFiles'));
const canStage = computed(() => !props.stageDisabled && props.stageCount > 0);

watch([() => props.count, () => props.stageCount, () => props.stageDisabled], () => {
  context.value = undefined;
});

function openContext(event: MouseEvent) {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  context.value = { x: event.clientX || bounds.left, y: event.clientY || bounds.bottom };
}

function stage() {
  if (canStage.value) {
    context.value = undefined;
    emit('stage');
  }
}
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
        @contextmenu.stop.prevent="openContext"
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
        <span
          v-if="hidden && count > 0"
          class="test-files-count"
        >{{ count }}</span>
      </button>
    </template>
  </v-tooltip>
  <v-menu
    v-if="context"
    :model-value="true"
    :target="[context.x, context.y]"
    context-menu
    location="bottom start"
    content-class="command-menu-overlay"
    :transition="false"
    @update:model-value="!$event && (context = undefined)"
  >
    <v-list
      class="command-menu"
      role="menu"
    >
      <button
        type="button"
        role="menuitem"
        :disabled="!canStage"
        @click="stage"
      >
        {{ t('git.stageTestFiles', { count: stageCount }, stageCount) }}
      </button>
    </v-list>
  </v-menu>
</template>

<style scoped lang="less">
.test-files-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  min-width: 1.5rem;
  height: 1.5rem;
  gap: .25rem;
  padding: 0 .25rem;
  border-radius: 3px;
  color: var(--muted);
}
.test-files-toggle svg {
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
}
.test-files-count {
  font-size: .6875rem;
  font-variant-numeric: tabular-nums;
  line-height: 1;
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
