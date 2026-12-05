<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { inject, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import type { WorkspaceSummary } from '@glink/protocol/workspace';
import { appKey } from '../../app-context.js';
import { RouteName } from '../../router.js';
import WorkspaceActions from './workspace-actions.vue';

const { t } = useI18n();
const app = inject(appKey)!;
const router = useRouter();
const catalog = app.catalog;
const dialog = useTemplateRef<HTMLDialogElement>('create-dialog');
const removal = ref<WorkspaceSummary>();
const removeDialog = useTemplateRef<HTMLDialogElement>('remove-dialog');
const name = ref('');
const paths = ref('');
const busy = ref(false);
const error = ref('');

const catalogController = new AbortController();
onMounted(async () => {
  try {
    await app.refreshCatalog(catalogController.signal);
  } catch (cause: unknown) {
    if (!catalogController.signal.aborted) {
      error.value = String(cause);
    }
  }
});
onUnmounted(() => catalogController.abort());

async function create() {
  busy.value = true;
  error.value = '';
  try {
    const workspace = await app.workspaceService.create({
      name: name.value,
      worktreePaths: paths.value
        .split('\n')
        .map((path) => path.trim())
        .filter(Boolean),
    });
    await app.refreshCatalog();
    dialog.value!.close();
    await router.push({ name: RouteName.workspace, params: { name: workspace.name } });
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    busy.value = false;
  }
}

async function remove() {
  busy.value = true;
  error.value = '';
  try {
    await app.workspaceService.remove(removal.value!.id);
    await app.refreshCatalog();
    removeDialog.value!.close();
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="workspace-starter">
    <header>
      <h1>{{ t('app.workspaces') }}</h1>
      <button
        class="create-workspace ws-button primary"
        @click="
          error = '';
          dialog!.showModal();
        "
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        {{ t('workspace.create') }}
      </button>
    </header>
    <p
      v-if="error && !dialog?.open && !removeDialog?.open"
      class="ws-error"
      role="alert"
    >
      {{ error }}
    </p>
    <section
      class="workspace-list"
      :aria-label="t('app.workspaces')"
    >
      <workspace-actions
        v-for="workspace in catalog?.workspaces"
        :key="workspace.id"
        :workspace="workspace"
        :disabled="busy"
      >
        <template #activator="{ props: menuProps, openContext }">
          <article
            class="workspace-card ws-panel"
            @contextmenu="openContext"
          >
            <router-link
              class="workspace-open"
              :to="{ name: RouteName.workspace, params: { name: workspace.name } }"
            >
              <svg
                class="workspace-symbol muted"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z"
                />
              </svg>
              <h2
                class="workspace-name"
                :title="workspace.name"
              >
                {{ workspace.name }}
              </h2>
              <span class="workspace-count muted">
                {{ t('workspace.projectCount', workspace.projectCount) }}
              </span>
              <svg
                class="open-arrow muted"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
            </router-link>
            <button
              v-bind="menuProps"
              class="workspace-actions-button muted"
              :aria-label="t('workspaceDeletion.actions')"
              :disabled="busy"
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <circle
                  cx="5"
                  cy="12"
                  r="1"
                /><circle
                  cx="12"
                  cy="12"
                  r="1"
                />
                <circle
                  cx="19"
                  cy="12"
                  r="1"
                />
              </svg>
            </button>
            <button
              class="remove muted"
              :aria-label="t('workspace.removeNamed', { name: workspace.name })"
              @click="
                removal = workspace;
                error = '';
                removeDialog!.showModal();
              "
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            </button>
          </article>
        </template>
      </workspace-actions>
    </section>
    <div
      v-if="!catalog?.workspaces.length"
      class="ws-empty"
    >
      {{ t('workspace.noWorkspaces') }}
    </div>
    <dialog
      ref="create-dialog"
      @cancel="!busy || $event.preventDefault()"
    >
      <form @submit.prevent="create">
        <h2>{{ t('workspace.create') }}</h2>
        <label class="ws-field">{{ t('common.name') }}<input
          v-model="name"
          required
          autofocus
          :disabled="busy"
        ></label><label class="ws-field">{{ t('git.worktreeDirectory') }}<textarea
          v-model="paths"
          rows="5"
          :placeholder="t('workspace.directoryPlaceholder')"
          :disabled="busy"
        />
        </label>
        <p
          v-if="error"
          class="ws-error"
          role="alert"
        >
          {{ error }}
        </p>
        <div class="ws-actions">
          <button
            type="button"
            class="ws-button"
            :disabled="busy"
            @click="dialog!.close()"
          >
            {{ t('common.cancel') }}
          </button><button
            class="ws-button primary"
            :disabled="busy || !name.trim()"
          >
            {{ busy ? t('workspace.creating') : t('workspace.createAction') }}
          </button>
        </div>
      </form>
    </dialog>
    <dialog ref="remove-dialog">
      <form @submit.prevent="remove">
        <h2>{{ t('workspace.removeTitle', { name: removal?.name }) }}</h2>
        <p class="remove-note muted">
          {{ t('workspace.removeHint') }}
        </p>
        <p
          v-if="error"
          class="ws-error"
          role="alert"
        >
          {{ error }}
        </p>
        <div class="ws-actions">
          <button
            type="button"
            class="ws-button"
            :disabled="busy"
            @click="removeDialog!.close()"
          >
            {{ t('common.cancel') }}
          </button><button
            class="ws-button"
            :disabled="busy"
          >
            {{ t('common.remove') }}
          </button>
        </div>
      </form>
    </dialog>
  </main>
</template>

<style scoped lang="less">
.workspace-starter {
  width: 100%;
  max-width: 72em;
  margin: 0 auto;
  padding: 1.5em 2em;
  overflow: auto;
}
header {
  display: flex;
  gap: 1em;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1.2em;
}
h1 {
  font-size: 1.4em;
  font-weight: 600;
}
.create-workspace {
  display: inline-flex;
  align-items: center;
  gap: 0.4em;
}
svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.workspace-list {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
}
.workspace-card {
  display: flex;
  align-items: center;
  padding-right: 0.6em;
}
.workspace-open {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 52px;
  align-items: center;
  gap: 1em;
  color: inherit;
  text-decoration: none;
  padding: 0.8em 1em;
  border-radius: inherit;
}
.workspace-open:hover { background: var(--ws-active); }
.workspace-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 500;
}
.workspace-count {
  flex-shrink: 0;
  font-size: 12px;
  white-space: nowrap;
}
.open-arrow { width: 14px; height: 14px; }
.remove {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
}
.remove:hover { color: var(--ws-red); }
.workspace-actions-button { display: grid; place-items: center; width: 32px; height: 32px;
  flex-shrink: 0; }
@media (max-width: 600px) {
  .workspace-starter { padding: 1em 0.5em; }
  .workspace-open { gap: 0.7em; }
}
.remove-note {
  padding: 1.5em 0;
}
</style>
