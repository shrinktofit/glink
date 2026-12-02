<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { inject, onMounted, onUnmounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import { appKey } from '../app-context.js';
import { RouteName } from '../router.js';
import {
  RecentEntryKind,
  type RecentEntry,
} from '../ui-state/recent-entries-store.js';
import { useRecentNavigation } from '../ui-state/use-recent-navigation.ts';
import NavigationEntryIcon from './navigation-entry-icon.vue';
import WorktreeOpenDialog from './git/worktree-open-dialog.vue';

const { t } = useI18n();

const app = inject(appKey)!;
const { recents, rows } = useRecentNavigation();
const openDialog = ref(false);
const catalogError = ref('');
const menu = ref<{ key: string; position?: [number, number] }>();
const controller = new AbortController();

onMounted(async () => {
  try {
    await app.refreshCatalog(controller.signal);
  } catch (cause: unknown) {
    if (!controller.signal.aborted) {
      catalogError.value = String(cause);
    }
  }
});
onUnmounted(() => controller.abort());

function setMenuOpen(key: string, open: boolean) {
  if (open) {
    menu.value = { key };
  } else if (menu.value?.key === key) {
    menu.value = undefined;
  }
}

function removeRecent(entry: RecentEntry) {
  menu.value = undefined;
  recents.remove(entry);
}
</script>

<template>
  <main class="starter">
    <h1>{{ t('app.start') }}</h1>
    <nav
      class="entry-actions"
      :aria-label="t('common.open')"
    >
      <router-link
        class="entry"
        :to="{ name: RouteName.workspaceStarter }"
      >
        <navigation-entry-icon :kind="RecentEntryKind.workspace" />
        <span>{{ t('app.workspaces') }}</span>
        <svg
          class="chevron"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </router-link>
      <button
        class="entry"
        @click="openDialog = true"
      >
        <navigation-entry-icon :kind="RecentEntryKind.worktree" />
        <span>{{ t('starter.openWorktreePrompt') }}</span>
        <svg
          class="chevron"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
    </nav>
    <p
      v-if="catalogError"
      class="ws-error"
      role="alert"
    >
      {{ catalogError }}
    </p>
    <p
      v-if="recents.storageError"
      class="ws-error"
      role="alert"
    >
      {{ t('starter.recentStorageError') }}{{ recents.storageError }}
    </p>
    <section aria-labelledby="recent-title">
      <h2 id="recent-title">
        {{ t('starter.recent') }}
      </h2>
      <div class="recent-list">
        <article
          v-for="row in rows"
          :key="row.key"
          class="recent-row ws-panel"
          @contextmenu.prevent="menu = { key: row.key, position: [$event.clientX, $event.clientY] }"
        >
          <router-link
            class="recent-open"
            :to="row.to"
            :title="row.detail"
          >
            <navigation-entry-icon :kind="row.entry.kind" />
            <span class="item-text">
              <span class="item-name">{{ row.name }}</span>
              <span class="item-detail muted">{{ row.detail }}</span>
            </span>
            <span class="item-type muted">
              {{ row.entry.kind === RecentEntryKind.workspace
                ? t('app.workspaces') : t('git.worktree') }}
            </span>
          </router-link>
          <v-menu
            :model-value="menu?.key === row.key"
            :target="menu?.key === row.key ? menu.position : undefined"
            :context-menu="!!menu?.position"
            location="bottom end"
            content-class="command-menu-overlay"
            :transition="false"
            @update:model-value="setMenuOpen(row.key, $event)"
          >
            <template #activator="{ props: activatorProps }">
              <button
                v-bind="activatorProps"
                class="more muted"
                :aria-label="t('starter.recentMenu', { name: row.name })"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <circle
                    cx="5"
                    cy="12"
                    r="1.5"
                  />
                  <circle
                    cx="12"
                    cy="12"
                    r="1.5"
                  />
                  <circle
                    cx="19"
                    cy="12"
                    r="1.5"
                  />
                </svg>
              </button>
            </template>
            <v-list
              class="command-menu"
              role="menu"
              :aria-label="t('starter.recentActions')"
            >
              <button
                role="menuitem"
                @click="removeRecent(row.entry)"
              >
                {{ t('starter.removeRecent') }}
              </button>
            </v-list>
          </v-menu>
        </article>
      </div>
      <p
        v-if="!rows.length"
        class="ws-empty"
      >
        {{ t('starter.noRecents') }}
      </p>
    </section>
    <worktree-open-dialog v-model="openDialog" />
  </main>
</template>

<style scoped lang="less">
.starter {
  width: 100%;
  max-width: 72em;
  margin: 0 auto;
  padding: 1.5em 2em;
  overflow: auto;
}
h1 { font-size: 1.4em; font-weight: 600; margin-bottom: 1.2em; }
.entry-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.8em;
  margin-bottom: 2em;
}
.entry {
  display: flex;
  align-items: center;
  gap: 0.8em;
  min-width: 0;
  min-height: 44px;
  padding: 0.8em 1em;
  border: 1px solid var(--ws-line);
  border-radius: 0.6em;
  background: var(--ws-surface);
  color: var(--ws-text);
  text-decoration: none;
  text-align: left;
  white-space: nowrap;
}
.entry > span { flex: 1; }
.entry > :first-child { color: var(--ws-blue); }
.entry:hover, .recent-open:hover { background: var(--ws-active); }
.chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  fill: none;
  stroke: var(--ws-muted);
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
section > h2 { font-size: 1em; font-weight: 500; color: var(--ws-muted); margin-bottom: 0.8em; }
.recent-list { display: flex; flex-direction: column; gap: 0.5em; }
.recent-row { display: flex; align-items: center; padding-right: 0.6em; }
.recent-open {
  display: flex;
  align-items: center;
  gap: 1em;
  flex: 1;
  min-width: 0;
  min-height: 58px;
  padding: 0.6em 1em;
  border-radius: inherit;
  color: inherit;
  text-decoration: none;
}
.recent-open > :first-child { color: var(--ws-muted); }
.item-text { display: grid; gap: 2px; min-width: 0; flex: 1; }
.item-name { font-size: 14px; font-weight: 500; }
.item-name, .item-detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item-detail, .item-type { font-size: 12px; }
.item-type { white-space: nowrap; flex-shrink: 0; }
.more { display: grid; place-items: center; width: 32px; height: 32px; flex-shrink: 0; }
.more svg { width: 16px; height: 16px; }
@media (max-width: 600px) {
  .starter { padding: 1em 0.5em; }
  .entry, .recent-open { gap: 0.7em; padding-inline: 0.8em; }
  .chevron { display: none; }
}
</style>
