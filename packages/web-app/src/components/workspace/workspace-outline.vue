<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, nextTick, ref, useTemplateRef } from 'vue';
import { RouterLink } from 'vue-router';
import { RouteName } from '../../router.js';
import {
  WorkspaceConnectionKind,
  type WorkspaceDocument,
  type WorkspaceProject,
  type WorkspaceProjectStatus,
  type ProjectDisableConfirmation,
} from '@glink/protocol/workspace';
import type { WorkspaceService } from '../../workspace/workspace-service.js';
import WorkspaceProjectEditor from './workspace-project-editor.vue';
import WorkspaceProjectDisableDialog from './workspace-project-disable-dialog.vue';
import WorktreeStateIcon, { WorktreeState } from './worktree-state-icon.vue';
import WorkspaceActions from './workspace-actions.vue';
import WorktreeDeleteDialog from '../git/worktree-delete-dialog.vue';
import OpenInVisualStudioCodeMenuItem from '../open-in-visual-studio-code-menu-item.vue';
import {
  ProjectDisableConfirmationError,
} from '../../workspace/project-disable-confirmation-error.js';

const { t, locale } = useI18n();
const props = defineProps<{
  workspace: WorkspaceDocument;
  statuses: WorkspaceProjectStatus[];
  selected: readonly string[];
  service: WorkspaceService;
  busy: boolean;
}>();
const expanded = defineModel<boolean>('expanded');
const emit = defineEmits<{
  changed: [workspace: WorkspaceDocument];
  select: [projectId: string, event: MouseEvent, order: readonly string[]];
}>();
const editing = ref<WorkspaceProject>();
const context = ref<{ id?: string; x: number; y: number }>();
const deleting = ref<readonly string[]>();
const contextMenu = useTemplateRef<HTMLElement>('context-menu');
const disabling = ref<{ project: WorkspaceProject; confirmation: ProjectDisableConfirmation }>();
const disableError = ref('');
const addDialog = useTemplateRef<HTMLDialogElement>('add-dialog');
const path = ref('');
const parent = ref('');
const working = ref(false);
const error = ref('');
const projectNameCollator = computed(() =>
  new Intl.Collator(locale.value, { numeric: true, sensitivity: 'base' }));
const orderedProjects = computed(() => [...props.workspace.projects].sort((left, right) =>
  Number(right.enabled) - Number(left.enabled)
  || projectNameCollator.value.compare(left.name, right.name),
));
const orderedProjectIds = computed(() => orderedProjects.value.map((project) => project.id));
const enabledProjects = computed(() =>
  props.workspace.projects.filter((project) => project.enabled),
);
const selectedProject = computed(() =>
  props.workspace.projects.find((project) => project.id === context.value?.id),
);
const contextProjectIds = computed(() => !context.value?.id
  ? []
  : props.selected.includes(context.value.id) ? [...props.selected] : [context.value.id]);
const contextDirectories = computed(() => contextProjectIds.value.map((id) =>
  props.workspace.projects.find((project) => project.id === id)!.worktreePath));

function status(id: string) {
  return props.statuses.find((item) => item.projectId === id);
}

function state(id: string): WorktreeState {
  const value = status(id);
  if (!value) {
    return WorktreeState.loading;
  }
  if (value.error) {
    return WorktreeState.unavailable;
  }
  return value.staged.length || value.unstaged.length
    ? WorktreeState.modified
    : WorktreeState.clean;
}

function projectTitle(project: WorkspaceProject) {
  const value = status(project.id);
  const clean = value?.error ?? (value
    ? state(project.id) === WorktreeState.modified ? t('git.notClean') : t('git.clean')
    : t('git.readingStatus'));
  const lines = [
    project.worktreePath,
    `${clean} · ${project.settled ? t('workspace.settled') : t('workspace.unsettled')}`,
  ];
  if (value?.operation) {
    lines.push(t(`gitOperation.kinds.${value.operation.kind}`));
  }
  if (!project.enabled) {
    lines.push(t('workspace.disabled'));
  }
  if (bindingChanged(project)) {
    lines.push(t('workspace.bindingMismatch'));
  }
  if (value && !value.error && value.baselineCommit === project.baseline?.commit
    && value.aheadCount) {
    lines.push(t('git.ahead', value.aheadCount));
  }
  return lines.join('\n');
}

function bindingChanged(project: WorkspaceProject) {
  const value = status(project.id);
  if (!value || value.error) {
    return false;
  }
  return value.bindingMismatch;
}

function locked(id: string) {
  return props.workspace.connections.some(
    (edge) => edge.to === id && edge.kind === WorkspaceConnectionKind.submodule,
  );
}

async function menu(event: MouseEvent, id?: string) {
  context.value = {
    id,
    x: event.clientX,
    y: event.clientY,
  };
  await nextTick();
  const bounds = contextMenu.value?.getBoundingClientRect();
  if (bounds && context.value) {
    context.value.x = Math.max(4, Math.min(event.clientX, window.innerWidth - bounds.width - 4));
    context.value.y = Math.max(4, Math.min(event.clientY, window.innerHeight - bounds.height - 4));
    contextMenu.value?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }
}

function add(parentId = '') {
  parent.value = parentId;
  path.value = '';
  error.value = '';
  context.value = undefined;
  addDialog.value!.showModal();
}

async function addProject() {
  working.value = true;
  error.value = '';
  try {
    emit(
      'changed',
      await props.service.addProject(props.workspace.id, path.value, parent.value || undefined),
    );
    addDialog.value!.close();
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    working.value = false;
  }
}

async function remove() {
  const id = context.value!.id!;
  context.value = undefined;
  working.value = true;
  error.value = '';
  try {
    emit('changed', await props.service.removeProject(props.workspace.id, id));
  } catch (cause: unknown) {
    error.value = String(cause);
  } finally {
    working.value = false;
  }
}

function edit(id: string) {
  editing.value = props.workspace.projects.find((project) => project.id === id);
}

async function setEnabled(project: WorkspaceProject, enabled: boolean, confirmDisable?: boolean) {
  context.value = undefined;
  working.value = true;
  error.value = '';
  disableError.value = '';
  try {
    const workspace = await props.service.setProjectEnabled(
      props.workspace.id, project.id, enabled, confirmDisable,
    );
    disabling.value = undefined;
    emit('changed', workspace);
  } catch (cause: unknown) {
    if (cause instanceof ProjectDisableConfirmationError) {
      disabling.value = { project, confirmation: cause.confirmation };
    } else if (disabling.value) {
      disableError.value = String(cause);
    } else {
      error.value = String(cause);
    }
  } finally {
    working.value = false;
  }
}

defineExpose({ edit, menu });
</script>
<template>
  <aside
    class="outline ws-panel"
    @contextmenu.prevent="menu($event)"
    @keydown.esc="context = undefined"
  >
    <header>
      <strong>{{ workspace.name }}</strong>
      <workspace-actions
        :workspace="workspace"
        :disabled="busy || working"
      />
      <button
        class="ws-icon"
        :aria-label="t('workspace.addProject')"
        :disabled="busy || working"
        @click="add()"
      >
        ＋
      </button>
    </header>
    <div class="outline-heading">
      <span>{{ t('workspace.outline') }}</span>
      <small class="muted">{{ workspace.projects.length }}</small>
    </div>
    <div
      class="projects"
      :aria-label="t('workspace.outline')"
    >
      <div
        v-for="project in orderedProjects"
        :key="project.id"
        class="project-row"
        :class="{ selected: selected.includes(project.id), inactive: !project.enabled }"
        @contextmenu.stop.prevent="menu($event, project.id)"
      >
        <button
          class="project-pick"
          :class="{ 'binding-changed': bindingChanged(project) }"
          :title="projectTitle(project)"
          :aria-pressed="selected.includes(project.id)"
          @click="emit('select', project.id, $event, orderedProjectIds)"
        >
          <worktree-state-icon
            class="clean-state"
            :state="state(project.id)"
          />
          <span class="name">{{ project.name }}</span>
          <span
            v-if="status(project.id)?.operation"
            class="operation-state"
            :title="t(`gitOperation.kinds.${status(project.id)!.operation!.kind}`)"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path d="M4 13V5a3 3 0 0 1 3-3h5m-3 3 3-3-3-3M1 10l3 3 3-3" />
            </svg>
          </span>
          <span
            class="settlement"
            :class="{ settled: project.settled }"
            :aria-label="project.settled ? t('workspace.settled') : t('workspace.unsettled')"
          >{{ project.settled ? '✓' : '○' }}</span>
        </button>
        <button
          class="ws-icon"
          :aria-label="t('workspace.editNamedProject', { name: project.name })"
          :disabled="busy || working"
          @click="edit(project.id)"
        >
          ⋯
        </button>
      </div>
      <p
        v-if="!workspace.projects.length"
        class="ws-empty"
      >
        {{ t('workspace.addWorktree') }}
      </p>
    </div>
    <p
      v-if="error && !addDialog?.open"
      class="ws-error"
      role="alert"
    >
      {{ error }}
    </p>
    <div class="legend muted">
      <div class="legend-line">
        <span class="legend-item"><worktree-state-icon
          :state="WorktreeState.modified"
        />{{ t('git.notClean') }}</span>
        <span class="legend-item"><worktree-state-icon
          :state="WorktreeState.clean"
        />{{ t('git.clean') }}</span>
      </div>
      <div><span class="settled">✓</span> {{ t('workspace.settledLegend') }}</div>
    </div>
    <footer class="muted">
      {{ t('workspace.settledCount', {
        settled: enabledProjects.filter((project) => project.settled).length,
        total: enabledProjects.length,
      }) }}
    </footer>
    <button
      class="outline-toggle"
      :aria-label="t('workspace.expandGraph')"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      {{ expanded ? '<|' : '|>' }}
    </button>
    <template v-if="context">
      <div
        class="dismiss"
        @click="context = undefined"
      />
      <div
        ref="context-menu"
        class="context command-menu"
        role="menu"
        :style="{ left: `${context.x}px`, top: `${context.y}px` }"
      >
        <button
          role="menuitem"
          :disabled="busy || working"
          @click="add(context?.id)"
        >
          {{ t(selectedProject ? 'workspace.addDependency' : 'workspace.addProject') }}
        </button><template v-if="selectedProject">
          <hr role="separator">
          <router-link
            v-if="!status(selectedProject.id)?.error"
            role="menuitem"
            :to="{ name: RouteName.worktree, params: {
              worktreePath: selectedProject.worktreePath.replaceAll('\\', '/'),
            } }"
            @click="context = undefined"
          >{{ t('git.openWorktree') }}</router-link>
          <button
            v-else
            role="menuitem"
            disabled
            :title="status(selectedProject.id)?.error"
          >
            {{ t('git.openWorktree') }}
          </button>
          <open-in-visual-studio-code-menu-item
            :directories="contextDirectories"
            :disabled="busy || working"
            @invoked="context = undefined"
          />
          <button
            role="menuitem"
            :disabled="busy || working"
            @click="
              edit(selectedProject.id);
              context = undefined;
            "
          >
            {{ t('workspace.editProject') }}
          </button>
          <button
            role="menuitem"
            :disabled="busy || working"
            @click="setEnabled(selectedProject, !selectedProject.enabled)"
          >
            {{ selectedProject.enabled
              ? t('workspace.disableProject') : t('workspace.enableProject') }}
          </button>
          <hr role="separator">
          <button
            role="menuitem"
            :disabled="busy || working || locked(selectedProject.id)"
            :title="locked(selectedProject.id)
              ? t('workspace.removeParentFirst') : t('workspace.removeAssociationOnly')"
            @click="remove"
          >
            {{ t('workspace.removeProject') }}
          </button>
          <button
            role="menuitem"
            class="danger"
            :disabled="busy || working"
            @click="
              deleting = contextProjectIds;
              context = undefined;
            "
          >
            {{ contextProjectIds.length > 1
              ? t('workspaceDeletion.selectedAction', { count: contextProjectIds.length })
              : t('workspaceDeletion.action') }}
          </button>
        </template>
      </div>
    </template>
    <worktree-delete-dialog
      v-if="deleting"
      :workspace="workspace"
      :project-ids="deleting"
      @close="deleting = undefined"
    />
    <workspace-project-disable-dialog
      v-if="disabling"
      :project-name="disabling.project.name"
      :confirmation="disabling.confirmation"
      :busy="working"
      :error="disableError"
      @cancel="disabling = undefined"
      @confirm="setEnabled(disabling.project, false, true)"
    />
    <dialog
      ref="add-dialog"
      @cancel="working && $event.preventDefault()"
    >
      <form @submit.prevent="addProject">
        <h2>{{ t('workspace.addProject') }}</h2>
        <label class="ws-field">{{ t('git.worktreeDirectory') }}<input
          v-model="path"
          required
          :disabled="working"
          autofocus
        ></label><label class="ws-field">{{ t('workspace.dependentProject') }}<select
          v-model="parent"
          :disabled="working"
        >
          <option value="">{{ t('workspace.rootProject') }}</option>
          <option
            v-for="project in workspace.projects"
            :key="project.id"
            :value="project.id"
          >
            {{ project.name }}
          </option>
        </select></label>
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
            :disabled="working"
            @click="addDialog!.close()"
          >
            {{ t('common.cancel') }}
          </button><button
            class="ws-button primary"
            :disabled="working || !path.trim()"
          >
            {{ t('common.add') }}
          </button>
        </div>
      </form>
    </dialog>
    <workspace-project-editor
      v-if="editing"
      :key="editing.id"
      :workspace="workspace"
      :project="editing"
      :service="service"
      @saved="emit('changed', $event)"
      @close="editing = undefined"
    />
  </aside>
</template>
<style scoped lang="less">
.outline {
  display: flex;
  flex-direction: column;
  background: var(--ws-side);
  padding: 1.2em;
  overflow: visible;
}
header {
  display: flex;
  align-items: center;
  gap: 0.5em;
  margin-bottom: 1.5em;
}
strong {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.outline-heading {
  display: flex;
  justify-content: space-between;
  margin-bottom: 0.7em;
  font-size: 0.9em;
}
.projects {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.project-row {
  display: flex;
  height: 2.45em;
  margin-bottom: 0.15em;
  border-radius: 0.4em;
}
.project-row.selected {
  background: var(--ws-active);
}
.project-row.inactive {
  color: var(--ws-muted);
  .project-pick,
  .ws-icon { opacity: var(--ws-inactive-opacity); }
  .clean-state,
  .settlement,
  .binding-changed .name::after { color: inherit; }
}
.project-pick {
  display: flex;
  align-items: center;
  gap: 0.6em;
  min-width: 0;
  flex: 1;
  padding: 0 0.4em;
  text-align: left;
}
.name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.binding-changed .name::after {
  content: ' ↯';
  color: var(--ws-orange);
}
.settlement {
  color: var(--ws-muted);
}
.operation-state { display: flex; color: #aa7a12; }
.operation-state svg { width: 14px; height: 14px; fill: none; stroke: currentColor;
  stroke-width: 1.2; }
.settled {
  color: var(--ws-green);
}
.legend {
  font-size: 0.8em;
  line-height: 1.8;
  margin: 1em 0;
}
.legend-line,
.legend-item {
  display: flex;
  align-items: center;
  gap: 0.4em;
}
.legend-line {
  flex-wrap: wrap;
  gap: 0.8em;
}
footer {
  font-size: 0.85em;
  padding-top: 1em;
  border-top: 1px solid var(--ws-line);
}
.outline-toggle {
  position: absolute;
  z-index: 22;
  left: calc(var(--outline-width) - 1em);
  top: 5.5em;
  width: 2em;
  height: 2.3em;
  border: 1px solid var(--ws-line);
  background: var(--ws-surface);
  color: var(--ws-muted);
  font-family: var(--font-mono);
}
.dismiss {
  position: fixed;
  inset: 0;
  z-index: 60;
}
.context {
  position: fixed;
  z-index: 61;
}
</style>
