<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { copyText } from '../../copy-text';

const props = defineProps<{
  x: number;
  y: number;
  sha: string;
  checkoutDisabled: boolean;
}>();
const emit = defineEmits<{ close: []; checkout: [] }>();
const menu = useTemplateRef<HTMLDivElement>('menu');
const position = ref({ left: '0px', top: '0px' });
const events = new AbortController();

async function copySha() {
  // Start copying during the gesture, while the menu still exists for the DOM copy path.
  const copying = copyText(props.sha, menu.value!);
  emit('close');
  try {
    await copying;
  } catch { /* Copy failures intentionally remain silent. */ }
}

function navigate(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const buttons = [...menu.value!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const offset = event.key === 'ArrowDown' ? 1 : buttons.length - 1;
    buttons[(index + offset) % buttons.length].focus();
  }
}

async function place() {
  await nextTick();
  const bounds = menu.value!.getBoundingClientRect();
  position.value = {
    left: `${Math.max(4, Math.min(props.x, window.innerWidth - bounds.width - 4))}px`,
    top: `${Math.max(4, Math.min(props.y, window.innerHeight - bounds.height - 4))}px`,
  };
}

onMounted(() => {
  menu.value!.showPopover();
  void place();
  (menu.value!.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu.value!).focus();
  window.addEventListener('resize', () => emit('close'), { signal: events.signal });
  document.addEventListener('scroll', () => emit('close'), {
    capture: true,
    signal: events.signal,
  });
});
watch(() => [props.x, props.y], place);
onUnmounted(() => events.abort());
</script>

<template>
  <div
    ref="menu"
    class="commit-menu command-menu"
    popover="auto"
    role="menu"
    aria-label="提交操作"
    tabindex="-1"
    :style="position"
    @toggle="$event.newState === 'closed' && emit('close')"
    @keydown="navigate"
  >
    <button
      role="menuitem"
      :disabled="checkoutDisabled"
      @click="!checkoutDisabled && emit('checkout')"
    >
      检出此提交（分离HEAD）
    </button>
    <hr role="separator">
    <button
      role="menuitem"
      @click="copySha"
    >
      复制 Commit SHA
    </button>
  </div>
</template>

<style scoped lang="less">
.commit-menu { position: fixed; inset: auto; margin: 0; }
</style>
