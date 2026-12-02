<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { GitFileChange } from '@glink/protocol/git';

defineProps<{ items: readonly GitFileChange[]; selectedPath?: string }>();
const emit = defineEmits<{ select: [file: GitFileChange] }>();
const { t } = useI18n();
</script>

<template>
  <section
    v-if="items.length"
    class="conflict-list"
    :aria-label="t('mergeEditor.conflicts')"
  >
    <h4>{{ t('mergeEditor.conflicts') }} <small>{{ items.length }}</small></h4>
    <button
      v-for="item in items"
      :key="item.path"
      class="conflict-file"
      :class="{ selected: item.path === selectedPath }"
      :title="item.path"
      @click="emit('select', item)"
    >
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
      ><path d="M8 2 1.5 13h13L8 2Z" /><path d="M8 6v3m0 1.5v.5" /></svg>
      <span>{{ item.path }}</span>
      <small>{{ item.conflict?.code }}</small>
    </button>
  </section>
</template>

<style scoped lang="less">
.conflict-list { border-bottom: 1px solid var(--divider); padding: .3em 0; }
h4 { padding: .3em .7em; color: #a57116; font-size: .75rem; font-weight: 500; }
small { font-weight: 400; color: var(--muted); margin-left: .4em; }
.conflict-file { display: flex;
  align-items: center;
  gap: .45em;
  width: 100%;
  padding: .35em .7em;
  text-align: left;
  font-size: .8rem;
  }
.conflict-file span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; flex: 1; }
.conflict-file:hover { background: var(--hover); }
.conflict-file.selected { background: color-mix(in srgb, var(--accent) 12%, transparent); }
svg { width: 14px; height: 14px; fill: none; stroke: #b47e18; stroke-width: 1.3; flex-shrink: 0; }
</style>
