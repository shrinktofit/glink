<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { inject, onWatcherCleanup, ref, shallowRef, watch } from 'vue';
import { RouterLink } from 'vue-router';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import { appKey } from '../../app-context.js';
import { RouteName } from '../../router.js';
import WorkspacePage from './workspace-page.vue';
import { useRecentEntriesStore } from '../../ui-state/recent-entries-store.js';

const { t } = useI18n();

const props = defineProps<{ name: string }>();
const app = inject(appKey)!;
const recents = useRecentEntriesStore();
const workspace = shallowRef<WorkspaceDocument>();
const loading = ref(false);
const error = ref('');

watch(
  () => props.name,
  async (name) => {
    const controller = new AbortController();
    onWatcherCleanup(() => controller.abort());
    workspace.value = undefined;
    error.value = '';
    loading.value = true;
    try {
      await app.refreshCatalog(controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      const matches = app.catalog.value!.workspaces.filter((entry) => entry.name === name);
      if (matches.length !== 1) {
        error.value = matches.length
          ? t('workspace.duplicateName')
          : t('workspace.notFound', { name });
        return;
      }
      const document = await app.workspaceService.get(matches[0].id, controller.signal);
      if (!controller.signal.aborted) {
        workspace.value = document;
        recents.recordWorkspace(document.id);
      }
    } catch (cause: unknown) {
      if (!controller.signal.aborted) {
        error.value = cause instanceof Error ? cause.message : String(cause);
      }
    } finally {
      if (!controller.signal.aborted) {
        loading.value = false;
      }
    }
  },
  { immediate: true },
);
</script>

<template>
  <workspace-page
    v-if="workspace"
    :key="workspace.id"
    v-model="workspace"
  />
  <main
    v-else
    class="route-state ws-panel"
  >
    <p
      v-if="loading"
      class="muted"
      role="status"
    >
      {{ t('workspace.opening') }}
    </p>
    <template v-else>
      <p
        class="ws-error"
        role="alert"
      >
        {{ error }}
      </p>
      <router-link
        class="ws-button"
        :to="{ name: RouteName.workspaceStarter }"
      >{{ t('workspace.backToList') }}</router-link>
    </template>
  </main>
</template>

<style scoped lang="less">
.route-state {
  flex: 1;
  display: grid;
  place-content: center;
  gap: 1em;
  text-align: center;
  padding: 2em;
}
a {
  color: var(--ws-blue);
  text-decoration: none;
  justify-self: center;
}
</style>
