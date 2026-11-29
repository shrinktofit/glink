<script setup lang="ts">
import { inject, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import type { WorkspaceSummary } from '@glink/protocol/workspace';
import { appKey } from '../../app-context.js';
import { RouteName } from '../../router.js';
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
      <h1>工作区</h1>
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
        创建工作区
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
      aria-label="工作区"
    >
      <article
        v-for="workspace in catalog?.workspaces"
        :key="workspace.id"
        class="workspace-card ws-panel"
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
            {{ workspace.projectCount }} 个项目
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
          class="remove muted"
          :aria-label="`移除工作区 ${workspace.name}`"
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
    </section>
    <div
      v-if="!catalog?.workspaces.length"
      class="ws-empty"
    >
      暂无工作区
    </div>
    <dialog
      ref="create-dialog"
      @cancel="!busy || $event.preventDefault()"
    >
      <form @submit.prevent="create">
        <h2>创建工作区</h2>
        <label class="ws-field">名称<input
          v-model="name"
          required
          autofocus
          :disabled="busy"
        ></label><label class="ws-field">Worktree 目录<textarea
          v-model="paths"
          rows="5"
          placeholder="每行一个目录，也可以稍后添加"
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
            取消
          </button><button
            class="ws-button primary"
            :disabled="busy || !name.trim()"
          >
            {{ busy ? '创建中…' : '创建' }}
          </button>
        </div>
      </form>
    </dialog>
    <dialog ref="remove-dialog">
      <form @submit.prevent="remove">
        <h2>移除 {{ removal?.name }}？</h2>
        <p class="remove-note muted">
          仅移除工作区记录，保留所有 worktree。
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
            取消
          </button><button
            class="ws-button"
            :disabled="busy"
          >
            移除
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
@media (max-width: 600px) {
  .workspace-starter { padding: 1em 0.5em; }
  .workspace-open { gap: 0.7em; }
}
.remove-note {
  padding: 1.5em 0;
}
</style>
