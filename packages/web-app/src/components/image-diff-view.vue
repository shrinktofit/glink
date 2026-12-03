<script setup lang="ts">
import { computed, reactive, ref, useTemplateRef, watch } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import { useI18n } from 'vue-i18n';
import type { GitImageDiff } from '@glink/protocol/git';

enum ComparisonMode {
  split = 'split',
  wipe = 'wipe',
}
enum ImageSide {
  original = 'original',
  modified = 'modified',
}
enum DragKind {
  pan = 'pan',
  divider = 'divider',
}

const props = defineProps<{ image: GitImageDiff }>();
const { t, locale } = useI18n();
const paneGap = 12;
const mode = ref(ComparisonMode.split);
const hasBoth = computed(() => !!props.image.original && !!props.image.modified);
const split = computed(() => hasBoth.value && mode.value === ComparisonMode.split);
const divider = ref(50);
const zoom = ref<number>();
const pan = reactive({ x: 0, y: 0 });
const viewport = useTemplateRef<HTMLDivElement>('viewport');
const size = reactive({ width: 0, height: 0 });
const dimensions = ref<Partial<Record<ImageSide, { width: number; height: number }>>>({});
const failed = ref<Partial<Record<ImageSide, boolean>>>({});
let drag: {
  kind: DragKind;
  pointerId: number;
  x: number;
  y: number;
  panX: number;
  panY: number;
}
| undefined;
const sides = computed(() => [
  {
    side: ImageSide.original,
    resource: props.image.original,
    label: t(hasBoth.value ? 'imageDiff.original' : 'imageDiff.removed'),
  },
  {
    side: ImageSide.modified,
    resource: props.image.modified,
    label: t(hasBoth.value ? 'imageDiff.modified' : 'imageDiff.added'),
  },
].flatMap(({ resource, ...entry }) => resource ? [{ ...entry, resource }] : []));
const extent = computed(() => ({
  width: Math.max(1, ...Object.values(dimensions.value).map((value) => value.width)),
  height: Math.max(1, ...Object.values(dimensions.value).map((value) => value.height)),
}));
const scale = computed(() => zoom.value ?? Math.max(0.01, Math.min(1,
  ((split.value ? (size.width - paneGap) / 2 : size.width) - 48)
  / extent.value.width,
  (size.height - 48) / extent.value.height)));
const planeStyle = computed(() => ({
  width: `${extent.value.width * scale.value}px`,
  height: `${extent.value.height * scale.value}px`,
  transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px)`,
}));
const percentage = computed(() => `${Math.round(scale.value * 100)}%`);

useResizeObserver(viewport, ([entry]) => {
  size.width = entry.contentRect.width;
  size.height = entry.contentRect.height;
});
for (const side of Object.values(ImageSide)) {
  watch(() => props.image[side]?.url, () => {
    delete dimensions.value[side];
    delete failed.value[side];
  });
}

function fit() {
  zoom.value = undefined;
  pan.x = 0;
  pan.y = 0;
}

function setZoom(value: number, x = 0, y = 0) {
  const next = Math.min(16, Math.max(0.01, value));
  const ratio = next / scale.value;
  pan.x = x - (x - pan.x) * ratio;
  pan.y = y - (y - pan.y) * ratio;
  zoom.value = next;
}

function wheel(event: WheelEvent) {
  const bounds = split.value
    ? (event.target as Element).closest('.image-side')?.getBoundingClientRect()
    : viewport.value!.getBoundingClientRect();
  if (!bounds) {
    return;
  }
  setZoom(scale.value * (event.deltaY < 0 ? 1.15 : 1 / 1.15),
    event.clientX - bounds.left - bounds.width / 2,
    event.clientY - bounds.top - bounds.height / 2);
}

function startDrag(event: PointerEvent, kind: DragKind) {
  if (event.button !== 0) {
    return;
  }
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  drag = {
    kind,
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    panX: pan.x,
    panY: pan.y,
  };
}

function move(event: PointerEvent) {
  if (event.pointerId !== drag?.pointerId) {
    return;
  }
  if (drag.kind === DragKind.pan) {
    pan.x = drag.panX + event.clientX - drag.x;
    pan.y = drag.panY + event.clientY - drag.y;
  } else {
    const bounds = viewport.value!.getBoundingClientRect();
    divider.value = Math.max(0, Math.min(100,
      (event.clientX - bounds.left) / bounds.width * 100));
  }
}

function dividerKey(event: KeyboardEvent) {
  switch (event.key) {
  case 'ArrowLeft':
    divider.value = Math.max(0, divider.value - 1);
    break;
  case 'ArrowRight':
    divider.value = Math.min(100, divider.value + 1);
    break;
  case 'Home':
    divider.value = 0;
    break;
  case 'End':
    divider.value = 100;
    break;
  default: return;
  }
  event.preventDefault();
}

function loaded(side: ImageSide, event: Event) {
  const image = event.target as HTMLImageElement;
  dimensions.value[side] = { width: image.naturalWidth, height: image.naturalHeight };
}

function imageStyle(side: ImageSide) {
  const dimensionsForSide = dimensions.value[side];
  return {
    width: `${(dimensionsForSide?.width ?? 0) * scale.value}px`,
    height: `${(dimensionsForSide?.height ?? 0) * scale.value}px`,
  };
}

function byteSize(bytes: number) {
  const number = new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 });
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${number.format(bytes / 1024)} KiB`
      : `${number.format(bytes / (1024 * 1024))} MiB`;
}
</script>

<template>
  <div
    class="image-diff-view"
    :style="{ '--image-pane-gap': `${paneGap}px` }"
  >
    <div
      class="image-toolbar"
      role="toolbar"
      :aria-label="t('imageDiff.comparison')"
    >
      <div
        v-if="hasBoth"
        class="comparison-modes"
      >
        <button
          :aria-label="t('imageDiff.split')"
          :aria-pressed="mode === ComparisonMode.split"
          @click="mode = ComparisonMode.split"
        >
          {{ t('imageDiff.split') }}
        </button>
        <button
          :aria-label="t('imageDiff.wipe')"
          :aria-pressed="mode === ComparisonMode.wipe"
          @click="mode = ComparisonMode.wipe"
        >
          {{ t('imageDiff.wipe') }}
        </button>
      </div>
      <span class="spacer" />
      <button
        :aria-label="t('imageDiff.zoomOut')"
        @click="setZoom(scale / 1.25)"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
        ><path d="M3 8h10" /></svg>
      </button>
      <button
        class="zoom-value"
        :aria-label="t('imageDiff.actualSize')"
        @click="setZoom(1)"
      >
        {{ percentage }}
      </button>
      <button
        :aria-label="t('imageDiff.zoomIn')"
        @click="setZoom(scale * 1.25)"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
        ><path d="M3 8h10M8 3v10" /></svg>
      </button>
      <button
        :aria-label="t('imageDiff.fit')"
        @click="fit"
      >
        {{ t('imageDiff.fit') }}
      </button>
    </div>
    <div
      class="image-metadata"
      :class="{ split, single: !hasBoth }"
    >
      <div
        v-for="entry in sides"
        :key="entry.side"
      >
        <span :class="!hasBoth ? entry.side : undefined">{{ entry.label }}</span>
        <span class="muted">
          <template v-if="dimensions[entry.side]">
            {{ dimensions[entry.side]!.width }} × {{ dimensions[entry.side]!.height }} ·
          </template>
          {{ byteSize(entry.resource.byteLength) }}
        </span>
      </div>
    </div>
    <div
      ref="viewport"
      class="image-viewport"
      :class="{ split }"
      @wheel.prevent="wheel"
      @pointerdown="startDrag($event, DragKind.pan)"
      @pointermove="move"
      @pointerup="drag = undefined"
      @pointercancel="drag = undefined"
      @lostpointercapture="drag = undefined"
    >
      <div
        v-for="entry in sides"
        :key="entry.side"
        class="image-side"
        :class="entry.side"
        :style="hasBoth && mode === ComparisonMode.wipe && entry.side === ImageSide.original
          ? { clipPath: `inset(0 ${100 - divider}% 0 0)` } : undefined"
      >
        <div
          class="image-plane"
          :style="planeStyle"
        >
          <img
            :key="entry.resource.url"
            :src="entry.resource.url"
            :alt="entry.label"
            :draggable="false"
            :style="imageStyle(entry.side)"
            @load="loaded(entry.side, $event)"
            @error="failed[entry.side] = true"
          >
        </div>
        <p
          v-if="failed[entry.side]"
          class="image-notice error"
          role="alert"
        >
          {{ t('imageDiff.loadFailed') }}
        </p>
        <p
          v-else-if="!dimensions[entry.side]"
          class="image-notice"
          role="status"
        >
          {{ t('common.loading') }}
        </p>
      </div>
      <button
        v-if="hasBoth && mode === ComparisonMode.wipe"
        class="wipe-handle"
        :style="{ left: `${divider}%` }"
        role="slider"
        :aria-label="t('imageDiff.divider')"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="Math.round(divider)"
        @pointerdown.stop="startDrag($event, DragKind.divider)"
        @keydown="dividerKey"
      >
        <span aria-hidden="true">↔</span>
      </button>
    </div>
  </div>
</template>

<style scoped lang="less">
.image-diff-view { display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; }
.image-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px;
  padding: 5px 8px; border-bottom: 1px solid var(--divider); font-size: .75rem; }
.comparison-modes { display: flex; gap: 2px; }
.spacer { flex: 1; }
button { display: inline-flex; align-items: center; justify-content: center; padding: 3px 8px;
  border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--text); }
button:hover { background: var(--hover); }
button[aria-pressed='true'] { background: var(--selected); color: var(--accent);
  border-color: var(--divider); }
button:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
button svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.4; }
.zoom-value { min-width: 4.5em; font-variant-numeric: tabular-nums; }
.image-metadata { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  border-bottom: 1px solid var(--divider); font-size: .75rem; }
.image-metadata > div { display: flex; flex-wrap: wrap; justify-content: space-between;
  gap: 4px 12px; padding: 6px 12px; min-width: 0; }
.image-metadata > div:first-child { border-right: 1px solid var(--divider); }
.image-metadata.split { column-gap: var(--image-pane-gap); }
.image-metadata.split > div:first-child { border-right: 0; }
.image-metadata.single { grid-template-columns: minmax(0, 1fr); }
.image-metadata.single > div { border-right: 0; }
.image-metadata.single .original { color: var(--deleted); }
.image-metadata.single .modified { color: var(--added); }
.muted { color: var(--muted); font-variant-numeric: tabular-nums; }
.image-viewport { position: relative; flex: 1; min-height: 0; overflow: hidden;
  touch-action: none; user-select: none; cursor: grab; background: var(--surface); }
.image-viewport:active { cursor: grabbing; }
.image-viewport.split { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: var(--image-pane-gap); }
.image-side { position: absolute; inset: 0; overflow: hidden; background: var(--surface); }
.image-side.original { z-index: 1; }
.split .image-side { position: relative; inset: auto; }
.image-plane { position: absolute; top: 50%; left: 50%; pointer-events: none; }
.image-plane img { position: absolute; inset: 0 auto auto 0; max-width: none;
  background: var(--surface);
  background-image: conic-gradient(var(--divider) 25%, transparent 0 50%,
    var(--divider) 0 75%, transparent 0); background-size: 16px 16px; }
.image-notice { position: absolute; inset: 0; display: grid; place-content: center;
  color: var(--muted); font-size: .8125rem; pointer-events: none; }
.image-notice.error { color: var(--error); }
.wipe-handle { position: absolute; z-index: 2; top: 0; bottom: 0; width: 28px;
  padding: 0; transform: translateX(-50%); cursor: ew-resize; border: 0; border-radius: 0;
  background: transparent; touch-action: none; }
.wipe-handle::before { content: ''; position: absolute; top: 0; bottom: 0; width: 2px;
  background: var(--accent); }
.wipe-handle span { position: relative; padding: 6px 3px; border-radius: 4px;
  background: var(--surface); color: var(--accent); border: 1px solid var(--accent); }
.wipe-handle:hover { background: transparent; }
</style>
