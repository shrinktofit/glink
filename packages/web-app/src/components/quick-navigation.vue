<script setup lang="ts">
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onWatcherCleanup,
  ref,
  useTemplateRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import { VDialog } from 'vuetify/components/VDialog';
import { useIntervalFn } from '@vueuse/core';
import { RecentEntryKind } from '../ui-state/recent-entries-store.ts';
import { useRecentNavigation } from '../ui-state/use-recent-navigation.ts';
import { RouteName } from '../router.ts';
import NavigationEntryIcon from './navigation-entry-icon.vue';
import WorktreeOpenDialog from './git/worktree-open-dialog.vue';
import { appKey } from '../app-context.ts';

const { t, locale } = useI18n();
const router = useRouter();
const app = inject(appKey)!;
const route = useRoute();
const { recents, rows, workspaces } = useRecentNavigation();
const open = ref(false);
const kind = ref(RecentEntryKind.worktree);
const query = ref('');
const activeIndex = ref(0);
const error = ref('');
const pathDialogOpen = ref(false);
const search = useTemplateRef<HTMLInputElement>('search');
const results = useTemplateRef<HTMLDivElement>('results');
let previousFocus: HTMLElement | undefined;
const now = ref(Date.now());
const { pause, resume } = useIntervalFn(() => now.value = Date.now(), 60_000, {
  immediate: false,
  immediateCallback: true,
});
const timeFormatter = computed(() => new Intl.RelativeTimeFormat(locale.value, {
  numeric: 'always',
  style: 'narrow',
}));
const timeUnits = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
] as const;

function relativeTime(timestamp: number) {
  const difference = timestamp - now.value;
  if (Math.abs(difference) < 60_000) {
    return t('quickNavigation.justNow');
  }
  const [unit, milliseconds] = timeUnits.find(([, duration]) =>
    Math.abs(difference) >= duration)!;
  return timeFormatter.value.format(Math.trunc(difference / milliseconds), unit);
}

const title = computed(() => kind.value === RecentEntryKind.worktree
  ? t('quickNavigation.repositories')
  : t('quickNavigation.workspaces'));
const entries = computed(() => {
  const text = query.value.trim().toLocaleLowerCase();
  const source = kind.value === RecentEntryKind.workspace ? workspaces.value : rows.value;
  return source.filter((row) => row.entry.kind === kind.value
    && `${row.name} ${row.detail}`.toLocaleLowerCase().includes(text))
    .map((row) => ({
      ...row,
      timestamp: row.entry.openedAt
        ?? (row.createdAt === undefined ? undefined : Date.parse(row.createdAt)),
      current: row.entry.kind === RecentEntryKind.workspace
        && route.name === RouteName.workspace && route.params.name === row.name,
    }));
});
const additionalTitle = computed(() => kind.value === RecentEntryKind.workspace
  ? t('quickNavigation.manageWorkspaces')
  : t('quickNavigation.openRepository'));

watch(entries, () => activeIndex.value = 0);
watch(() => route.fullPath, () => open.value = false);
watch(open, (visible) => {
  if (visible) {
    resume();
  } else {
    pause();
    restoreFocus();
  }
}, { flush: 'post' });
watch([open, kind], async ([visible, mode]) => {
  if (!visible || mode !== RecentEntryKind.workspace) {
    return;
  }
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  try {
    await app.refreshCatalog(controller.signal);
  } catch (cause: unknown) {
    if (!controller.signal.aborted) {
      error.value = String(cause);
    }
  }
});
watch(activeIndex, async () => {
  await nextTick();
  results.value?.querySelector<HTMLElement>('[aria-selected="true"]')
    ?.scrollIntoView({ block: 'nearest' });
});

async function show(mode: RecentEntryKind) {
  if (!open.value) {
    previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined;
  }
  kind.value = mode;
  query.value = '';
  activeIndex.value = 0;
  error.value = '';
  open.value = true;
  await nextTick();
  if (open.value) {
    search.value!.focus();
  }
}

function restoreFocus() {
  if (open.value) {
    return;
  }
  if (previousFocus?.isConnected) {
    previousFocus.focus({ preventScroll: true });
  }
  previousFocus = undefined;
}

function shortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing
    || event.ctrlKey || event.altKey || event.metaKey) {
    return;
  }
  const key = event.key.toLowerCase();
  if (key !== 'r' && key !== 'w') {
    return;
  }
  if (event.composedPath().some((node) => node instanceof HTMLElement
    && (node.isContentEditable
      || node.matches('input, textarea, select, [role="textbox"], .monaco-editor')))) {
    return;
  }
  if (!open.value
    && document.querySelector('dialog[open], .v-overlay--active[aria-modal="true"]')) {
    return;
  }
  event.preventDefault();
  const mode = key === 'r' ? RecentEntryKind.worktree : RecentEntryKind.workspace;
  if (open.value && kind.value === mode) {
    open.value = false;
  } else {
    void show(mode);
  }
}

async function visit(to: RouteLocationRaw) {
  error.value = '';
  try {
    await router.push(to);
    open.value = false;
  } catch (cause: unknown) {
    error.value = String(cause);
  }
}

async function openAdditionalDestination() {
  if (kind.value === RecentEntryKind.workspace) {
    await visit({ name: RouteName.workspaceStarter });
  } else {
    open.value = false;
    await nextTick();
    pathDialogOpen.value = true;
  }
}

function navigate(event: KeyboardEvent) {
  if (event.isComposing) {
    event.stopPropagation();
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (entries.value.length) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      activeIndex.value = (activeIndex.value + step + entries.value.length) % entries.value.length;
    }
  } else if (event.key === 'Enter' && entries.value[activeIndex.value]) {
    event.preventDefault();
    void visit(entries.value[activeIndex.value].to);
  }
}

function blur() {
  open.value = false;
}

onMounted(() => {
  window.addEventListener('keydown', shortcut);
  window.addEventListener('blur', blur);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', shortcut);
  window.removeEventListener('blur', blur);
});
</script>

<template>
  <v-dialog
    v-model="open"
    class="quick-navigation-overlay"
    content-class="quick-navigation-panel workspace-theme"
    transition="quick-navigation-slide"
    aria-labelledby="quick-navigation-title"
    :opacity="0.16"
  >
    <header class="quick-navigation-header">
      <navigation-entry-icon :kind="kind" />
      <h2 id="quick-navigation-title">
        {{ title }}
      </h2>
      <button
        type="button"
        class="ws-icon"
        :aria-label="t('common.close')"
        @click="open = false"
      >
        ×
      </button>
    </header>
    <div class="quick-navigation-search">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
      >
        <circle
          cx="10.5"
          cy="10.5"
          r="6.5"
        />
        <path d="m16 16 4 4" />
      </svg>
      <input
        ref="search"
        v-model="query"
        class="quick-navigation-query"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        aria-autocomplete="list"
        aria-controls="quick-navigation-results"
        :aria-expanded="open"
        :aria-label="t('quickNavigation.search')"
        :aria-activedescendant="entries.length
          ? `quick-navigation-option-${activeIndex}`
          : undefined"
        :placeholder="t('quickNavigation.search')"
        @keydown="navigate"
      >
    </div>
    <p
      v-if="error || recents.storageError"
      class="ws-error"
      role="alert"
    >
      {{ error || `${t('starter.recentStorageError')}${recents.storageError}` }}
    </p>
    <div
      id="quick-navigation-results"
      ref="results"
      class="quick-navigation-results"
      role="listbox"
      :aria-label="title"
    >
      <button
        v-for="(row, index) in entries"
        :id="`quick-navigation-option-${index}`"
        :key="row.key"
        type="button"
        class="quick-navigation-entry"
        role="option"
        tabindex="-1"
        :aria-selected="index === activeIndex"
        :aria-current="row.current ? 'page' : undefined"
        :title="row.detail"
        @pointermove="activeIndex = index"
        @click="visit(row.to)"
      >
        <navigation-entry-icon :kind="row.entry.kind" />
        <span class="quick-navigation-entry-text">
          <span class="quick-navigation-entry-name">{{ row.name }}</span>
          <span class="quick-navigation-entry-detail">{{ row.detail }}</span>
        </span>
        <span class="quick-navigation-entry-meta">
          <span
            v-if="row.current"
            class="quick-navigation-current"
          >{{ t('quickNavigation.current') }}</span>
          <time
            v-if="row.timestamp !== undefined"
            class="quick-navigation-time"
            :datetime="new Date(row.timestamp).toISOString()"
            :title="t(row.entry.openedAt === undefined
              ? 'quickNavigation.createdAt' : 'quickNavigation.openedAt', {
              time: new Date(row.timestamp).toLocaleString(locale),
            })"
          >{{ row.entry.openedAt === undefined
            ? t('quickNavigation.createdAgo', { time: relativeTime(row.timestamp) })
            : relativeTime(row.timestamp) }}</time>
          <span
            v-else
            class="quick-navigation-time"
            :title="t('quickNavigation.openingTimeUnknown')"
          >—</span>
        </span>
      </button>
      <p
        v-if="!entries.length"
        class="quick-navigation-empty"
      >
        {{ query.trim() ? t('quickNavigation.noMatches')
          : kind === RecentEntryKind.workspace ? t('quickNavigation.noWorkspaces')
            : t('starter.noRecents') }}
      </p>
    </div>
    <button
      type="button"
      class="quick-navigation-additional"
      :aria-label="additionalTitle"
      @click="openAdditionalDestination"
    >
      <navigation-entry-icon :kind="kind" />
      {{ additionalTitle }}
    </button>
    <footer class="quick-navigation-footer">
      <span><kbd>↑↓</kbd> {{ t('quickNavigation.select') }}</span>
      <span><kbd>Enter</kbd> {{ t('common.open') }}</span>
      <span><kbd>Esc</kbd> {{ t('common.close') }}</span>
    </footer>
  </v-dialog>
  <worktree-open-dialog v-model="pathDialogOpen" />
</template>

<style lang="less">
.quick-navigation-overlay > .quick-navigation-panel {
  position: absolute;
  top: 10dvh;
  left: 0;
  width: max(20rem, 24vw);
  max-width: calc(100vw - 1rem);
  height: 80dvh;
  max-height: 80dvh;
  margin: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--ws-line);
  border-left: 0;
  border-radius: 0 .65rem .65rem 0;
  background: var(--ws-surface);
  box-shadow: .4rem .8rem 2rem rgb(20 30 45 / 12%);
}
.quick-navigation-panel {
  .quick-navigation-header {
    display: flex;
    align-items: center;
    gap: .6rem;
    flex-shrink: 0;
    padding: .85rem .9rem .65rem;
    h2 { flex: 1; font-size: .9rem; font-weight: 600; }
    > svg { color: var(--ws-blue); }
  }
  .quick-navigation-search {
    display: flex;
    align-items: center;
    gap: .5rem;
    margin: 0 .65rem .65rem;
    padding: .45rem .55rem;
    border: 1px solid var(--ws-line);
    border-radius: .35rem;
    &:focus-within { border-color: var(--ws-blue); }
    svg { width: 1rem; height: 1rem; flex-shrink: 0; color: var(--ws-muted); }
    .quick-navigation-query {
      width: 100%;
      min-width: 0;
      padding: .15rem 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      outline: none;
    }
  }
  .quick-navigation-results {
    min-height: 0;
    flex: 1;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 0 .4rem .4rem;
  }
  .quick-navigation-entry {
    display: flex;
    align-items: center;
    gap: .65rem;
    width: 100%;
    padding: .65rem .55rem;
    text-align: left;
    &[aria-selected="true"] { background: var(--ws-active); }
    > svg { color: var(--ws-muted); }
  }
  .quick-navigation-entry-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: .15rem;
  }
  .quick-navigation-current { flex-shrink: 0; font-size: .7rem; color: var(--ws-blue); }
  .quick-navigation-entry-meta { display: flex; flex-direction: column; align-items: flex-end;
    flex-shrink: 0; gap: .1rem; white-space: nowrap; }
  .quick-navigation-time { font-size: .7rem; color: var(--ws-muted); }
  .quick-navigation-entry-name,
  .quick-navigation-entry-detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .quick-navigation-entry-name { font-weight: 500; }
  .quick-navigation-entry-detail { font-size: .75rem; color: var(--ws-muted); }
  .quick-navigation-empty { padding: 1.5rem .5rem; color: var(--ws-muted); text-align: center; }
  .quick-navigation-additional {
    display: flex;
    align-items: center;
    gap: .65rem;
    flex-shrink: 0;
    margin: 0 .4rem .4rem;
    padding: .65rem .55rem;
    color: var(--ws-blue);
    text-align: left;
  }
  .quick-navigation-footer {
    display: flex;
    gap: .85rem;
    flex-shrink: 0;
    border-top: 1px solid var(--ws-line);
    padding: .65rem .9rem;
    color: var(--ws-muted);
    font-size: .7rem;
    kbd { font-size: inherit; }
  }
}
.quick-navigation-slide-enter-active { transition: transform 180ms cubic-bezier(.16, 1, .3, 1); }
.quick-navigation-slide-leave-active { transition: transform 140ms cubic-bezier(.4, 0, 1, 1); }
.quick-navigation-slide-enter-from,
.quick-navigation-slide-leave-to { transform: translateX(-105%); }
@media (prefers-reduced-motion: reduce) {
  .quick-navigation-slide-enter-active,
  .quick-navigation-slide-leave-active { transition: none; }
}
</style>
