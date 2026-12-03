<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import {
  computed,
  inject,
  onMounted,
  onUnmounted,
  onWatcherCleanup,
  ref,
  useTemplateRef,
  watch,
} from 'vue';
import {
  GitIndexAction,
  type FileDiffResponse,
  type GitFileChange,
  type WorktreeStatus,
  type GitCommitInput,
} from '@glink/protocol/git';
import { GitRepoService } from '../../git/git-repo-service.ts';
import GitOperationBar from '../git/git-operation-bar.vue';
import { provideMergeDraftGuard } from '../../git/merge-draft-guard.ts';
import type {
  WorkspaceCommit,
  WorkspaceCommitResult,
  WorkspaceDocument,
  WorkspaceProjectStatus,
  WorkspaceChangesSnapshot,
} from '@glink/protocol/workspace';
import { WorkspaceConnectionKind } from '@glink/protocol/workspace';
import { appKey } from '../../app-context.js';
import {
  gitIndexPendingPaths,
  GitIndexScope,
  type GitIndexTarget,
} from '../../git/git-index-target.ts';
import type {
  PendingWorkspaceIndex,
  WorkspaceIndexTarget,
} from '../../workspace/workspace-index-target.js';
import { nextChangeAfterIndex, orderGitChanges } from '../../git/git-index-selection.js';
import { useChangeListFilterStore } from '../../ui-state/change-list-filter-store.ts';
import { workspaceChangeGroups } from '../../workspace/workspace-change-groups.js';
import { createFileTreeSelection, fileTreeSelectionKey } from '../file-tree-selection.js';
import GitFileDiff from '../git/git-file-diff.vue';
import SplitPane from '../split-pane.vue';
import WorkspaceOutline from './workspace-outline.vue';
import WorkspaceProjectGraph from './workspace-project-graph.vue';
import WorkspaceChangeList from './workspace-change-list.vue';
import GitDiscardDialog from '../git/git-discard-dialog.vue';
import type { GitDiscardTarget } from '../../git/git-discard-target.ts';
import WorkspaceCommitForm from './workspace-commit-form.vue';
import WorkspaceCommitDetail from './workspace-commit-detail.vue';
import WorkspaceHistory from './workspace-history.vue';
import { provideReviewScope } from '../../review/review-scope.js';
import { ReviewComparison, ReviewScopeKind, type ReviewSource } from '../../review/review-types.js';

const { t } = useI18n();
const workspace = defineModel<WorkspaceDocument>({ required: true });
const app = inject(appKey)!;
const service = app.workspaceService;
const mergeDraft = provideMergeDraftGuard();
enum WorkspaceTab {
  local = 'local',
  history = 'history',
}
const tab = ref(WorkspaceTab.local);
const statuses = ref<WorkspaceProjectStatus[]>([]);
const statusesReady = computed(() => workspace.value.projects.every((project) =>
  statuses.value.some((status) => status.projectId === project.id),
));
const commits = ref<WorkspaceCommit[]>([]);
const historyErrors = ref<Array<{ projectId: string; error: string }>>([]);
const historyLoading = ref(false);
const historyReady = ref(false);
const historyError = ref('');
// Outline selection defines browsing scope independently of file and commit focus.
const selectedProjectIds = ref(workspace.value.projects.slice(0, 1).map((project) => project.id));
const projectSelectionAnchor = ref(selectedProjectIds.value[0]);
const projectIds = computed(() => workspace.value.projects.map((project) => project.id));
const selectedProjectSet = computed(() => new Set(selectedProjectIds.value));
const operations = computed(() => statuses.value.flatMap((status) => {
  const project = workspace.value.projects.find((project) => project.id === status.projectId);
  return status.operation && project && selectedProjectSet.value.has(project.id)
    ? [{
      project,
      status,
      operation: status.operation,
      repo: new GitRepoService(app.gitService, project.worktreePath),
    }]
    : [];
}));
const grouped = computed(() => selectedProjectIds.value.length > 1);
const scopeName = computed(() => {
  if (!selectedProjectIds.value.length) {
    return t('workspace.noProjectsSelected');
  }
  if (!grouped.value) {
    return workspace.value.projects.find(
      (project) => selectedProjectSet.value.has(project.id),
    )?.name;
  }
  return selectedProjectIds.value.length === workspace.value.projects.length
    ? t('workspace.allProjects')
    : t('workspace.projectCount', selectedProjectIds.value.length);
});
const visibleCommits = computed(() =>
  commits.value.filter((commit) => selectedProjectSet.value.has(commit.projectId)),
);
const visibleHistoryErrors = computed(() =>
  historyErrors.value.filter((entry) => selectedProjectSet.value.has(entry.projectId)),
);
const expanded = ref(false);
const busy = ref(false);
const discardTargets = ref<readonly GitDiscardTarget[]>();
const pendingIndex = ref<readonly PendingWorkspaceIndex[]>([]);
const refreshing = ref(false);
const loading = computed(() => refreshing.value && !statusesReady.value);
const refreshKey = ref(0);
const historyRefreshKey = ref(0);
const error = ref('');
const diffError = ref('');
const selection = ref<{ projectId: string; path: string; staged: boolean }>();
const selectionGroupIds = computed(() =>
  projectIds.value.filter((id) => selectedProjectSet.value.has(id)),
);
const unstagedSelection = createFileTreeSelection(selectionGroupIds);
const stagedSelection = createFileTreeSelection(selectionGroupIds);
const changeFilters = useChangeListFilterStore();
let fileSelectionVersion = 0;
watch([
  () => unstagedSelection.state.selectedKeys,
  () => unstagedSelection.state.current,
  () => stagedSelection.state.selectedKeys,
  () => stagedSelection.state.current,
], () => fileSelectionVersion++, { flush: 'sync' });
const diff = ref<FileDiffResponse>();
const diffRepo = computed(() => {
  const project = workspace.value.projects.find((project) =>
    project.id === selection.value?.projectId);
  return project ? new GitRepoService(app.gitService, project.worktreePath) : undefined;
});
const diffLoading = ref(false);
const diffTitle = computed(() => {
  const project = workspace.value.projects.find((item) => item.id === selection.value?.projectId);
  return selection.value
    ? grouped.value ? `${project?.name} / ${selection.value.path}` : selection.value.path
    : undefined;
});
const selectedCommits = ref<WorkspaceCommit[]>([]);
const reviewCommit = ref<{ projectId: string; sha: string; baseCommit?: string }>();
const detailCommit = computed(() => reviewCommit.value ?? selectedCommits.value[0]);
const comparisonBase = computed(() => reviewCommit.value
  ? reviewCommit.value.baseCommit
  : selectedCommits.value.length === 2 ? selectedCommits.value[1].sha : undefined);
const selectionError = computed(() => {
  if (reviewCommit.value) {
    return undefined;
  }
  if (selectedCommits.value.length > 2) {
    return t('git.selectOneOrTwoCommits');
  }
  if (selectedCommits.value.length === 2
    && selectedCommits.value[0].projectId !== selectedCommits.value[1].projectId) {
    return t('git.selectCommitsInSameProject');
  }
  return undefined;
});
const commitProject = computed(() =>
  workspace.value.projects.find((project) => project.id === detailCommit.value?.projectId),
);
provideReviewScope(computed(() => ({
  kind: ReviewScopeKind.workspace,
  id: workspace.value.id,
  name: workspace.value.name,
})), ({ source }) => {
  if (!mergeDraft.confirmDiscard()) {
    return;
  }
  const project = workspace.value.projects.find((item) => item.id === source.projectId);
  if (!project) {
    error.value = t('workspace.missingCommentProject');
    return;
  }
  if (!selectedProjectSet.value.has(project.id)) {
    selectedProjectIds.value = [...selectedProjectIds.value, project.id];
  }
  if (source.comparison === ReviewComparison.commit) {
    tab.value = WorkspaceTab.history;
    reviewCommit.value = {
      projectId: project.id,
      sha: source.commit!,
      baseCommit: source.baseCommit,
    };
    selectedCommits.value = commits.value.filter((commit) => commit.projectId === project.id
      && (commit.sha === source.commit || commit.sha === source.baseCommit));
  } else {
    tab.value = WorkspaceTab.local;
    const staged = source.comparison === ReviewComparison.staged;
    selection.value = { projectId: project.id, path: source.path, staged };
    const treeSelection = staged ? stagedSelection : unstagedSelection;
    treeSelection.state.replace(fileTreeSelectionKey(project.id, source.path));
  }
});
const reviewSource = computed<ReviewSource | undefined>(() => {
  const selected = selection.value;
  const project = workspace.value.projects.find((item) => item.id === selected?.projectId);
  return selected && project
    ? {
      worktreePath: project.worktreePath,
      projectId: project.id,
      projectName: project.name,
      path: selected.path,
      comparison: selected.staged ? ReviewComparison.staged : ReviewComparison.unstaged,
      head: statuses.value.find((status) => status.projectId === project.id)?.head,
    }
    : undefined;
});

function selectHistoryCommits(commits: WorkspaceCommit[]) {
  reviewCommit.value = undefined;
  selectedCommits.value = commits;
}

const result = ref<WorkspaceCommitResult>();
const outline = useTemplateRef('outline');
const commitForm = useTemplateRef('commit-form');
const columns = ref(0.32);
const rows = ref(0.43);
const changeRows = ref(0.54);
let refreshController: AbortController | undefined;
let relatedStatusController: AbortController | undefined;
// A newer index mutation cancels reads, but must retain their unfinished invalidations.
const pendingStatusIds = new Set<string>();
const staleMetadataIds = new Set<string>();
let structureDirty = false;

watch(projectIds, (ids, previous) => {
  const existing = new Set(ids);
  statuses.value = statuses.value.filter((status) => existing.has(status.projectId));
  commits.value = commits.value.filter((commit) => existing.has(commit.projectId));
  historyErrors.value = historyErrors.value.filter((entry) => existing.has(entry.projectId));
  for (const pending of [pendingStatusIds, staleMetadataIds]) {
    for (const id of pending) {
      if (!existing.has(id)) {
        pending.delete(id);
      }
    }
  }
  const remaining = selectedProjectIds.value.filter((id) => ids.includes(id));
  if (remaining.length !== selectedProjectIds.value.length) {
    selectedProjectIds.value = remaining.length ? remaining : ids.slice(0, 1);
  } else if (!previous.length && ids.length && !remaining.length) {
    selectedProjectIds.value = ids.slice(0, 1);
  }
  if (!ids.includes(projectSelectionAnchor.value)) {
    projectSelectionAnchor.value = selectedProjectIds.value[0];
  }
});

function selectProject(
  id: string,
  event: MouseEvent,
  order: readonly string[] = projectIds.value,
) {
  if (!mergeDraft.confirmDiscard()) {
    return;
  }
  const ids = projectIds.value;
  let next = new Set(selectedProjectIds.value);
  const additive = event.ctrlKey || event.metaKey;
  if (event.shiftKey) {
    const start = order.indexOf(projectSelectionAnchor.value ?? id);
    const end = order.indexOf(id);
    if (!additive) {
      next.clear();
    }
    for (const projectId of order.slice(Math.min(start, end), Math.max(start, end) + 1)) {
      next.add(projectId);
    }
    projectSelectionAnchor.value ??= id;
  } else {
    if (additive) {
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
    } else {
      next = new Set([id]);
    }
    projectSelectionAnchor.value = id;
  }
  const selected = ids.filter((projectId) => next.has(projectId));
  if (selected.length !== selectedProjectIds.value.length
    || selected.some((projectId, index) => projectId !== selectedProjectIds.value[index])) {
    selectedProjectIds.value = selected;
  }
}

watch(selectedProjectSet, (ids) => {
  if (selection.value && !ids.has(selection.value.projectId)) {
    selection.value = undefined;
  }
  if (reviewCommit.value && !ids.has(reviewCommit.value.projectId)) {
    reviewCommit.value = undefined;
  }
});

watch(visibleCommits, (commits) => {
  const retained = commits.filter((commit) => selectedCommits.value.some((selected) =>
    selected.projectId === commit.projectId && selected.sha === commit.sha));
  selectedCommits.value = retained.length ? retained : commits.slice(0, 1);
});

watch([selectedProjectIds, historyRefreshKey], async ([ids], [previousIds]) => {
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  if (ids !== previousIds) {
    historyReady.value = false;
  }
  historyError.value = '';
  if (!ids.length) {
    commits.value = [];
    historyErrors.value = [];
    historyLoading.value = false;
    historyReady.value = true;
    return;
  }
  historyLoading.value = true;
  try {
    const history = await service.history(workspace.value.id, ids, controller.signal);
    if (!controller.signal.aborted) {
      commits.value = history.commits;
      historyErrors.value = history.errors;
      historyReady.value = true;
    }
  } catch (cause: unknown) {
    if (!controller.signal.aborted) {
      historyError.value = String(cause);
    }
  } finally {
    if (!controller.signal.aborted) {
      historyLoading.value = false;
    }
  }
}, { immediate: true });

function applyStatuses(updates: WorkspaceProjectStatus[], metadataFresh = true) {
  const states = new Map(statuses.value.map((status) => [status.projectId, status]));
  for (const status of updates) {
    if (metadataFresh && !status.error) {
      staleMetadataIds.delete(status.projectId);
    }
    states.set(status.projectId, status);
  }
  statuses.value = workspace.value.projects.flatMap((project) => {
    const status = states.get(project.id);
    return status ? [status] : [];
  });
  const selected = selection.value;
  const current = updates.find((status) => status.projectId === selected?.projectId);
  if (selected && current) {
    if (!mergeDraft.dirty.value && !(selected.staged ? current.staged : current.unstaged)
      .some((file) => file.path === selected.path)) {
      selection.value = undefined;
    }
    refreshKey.value++;
  }
}

async function refreshRelatedStatuses(updates: readonly WorkspaceChangesSnapshot[]) {
  for (const state of updates) {
    if (!staleMetadataIds.has(state.projectId)) {
      pendingStatusIds.delete(state.projectId);
    } else {
      pendingStatusIds.add(state.projectId);
    }
  }
  for (const state of updates) {
    const projectId = state.projectId;
    const project = workspace.value.projects.find((project) => project.id === projectId)!;
    const registeredPaths = new Set(workspace.value.connections
      .filter((connection) => connection.kind === WorkspaceConnectionKind.submodule
        && connection.from === projectId)
      .map((connection) => workspace.value.projects.find((child) => child.id === connection.to)!
        .worktreePath.slice(project.worktreePath.length + 1)));
    if (state.submodulePaths && (registeredPaths.size !== state.submodulePaths.length
      || state.submodulePaths.some((path) => !registeredPaths.has(path)))) {
      structureDirty = true;
    }
    const related = new Set([projectId]);
    let count: number;
    do {
      count = related.size;
      for (const connection of workspace.value.connections) {
        if (connection.kind === WorkspaceConnectionKind.submodule && related.has(connection.to)) {
          related.add(connection.from);
        }
      }
    } while (related.size !== count);
    related.delete(projectId);
    for (const id of related) {
      pendingStatusIds.add(id);
    }
  }
  if (!pendingStatusIds.size && !structureDirty) {
    return;
  }
  const controller = new AbortController();
  relatedStatusController = controller;
  try {
    // Use the fetched snapshot here; v-model prop updates may arrive on the next render.
    let document = workspace.value;
    if (structureDirty) {
      document = await service.get(document.id, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      workspace.value = document;
      structureDirty = false;
      const knownIds = new Set(statuses.value.map((status) => status.projectId));
      for (const project of document.projects) {
        if (!knownIds.has(project.id)) {
          pendingStatusIds.add(project.id);
        }
      }
    }
    const ids = [...pendingStatusIds].filter((id) =>
      document.projects.some((project) => project.id === id),
    );
    if (!ids.length) {
      return;
    }
    const states = await service.status(workspace.value.id, {
      projectIds: ids,
      signal: controller.signal,
    });
    if (!controller.signal.aborted) {
      applyStatuses(states);
      for (const id of ids) {
        pendingStatusIds.delete(id);
      }
    }
  } catch (cause: unknown) {
    if (!controller.signal.aborted) {
      error.value = [error.value, t('workspace.refreshRelatedFailed', { error: String(cause) })]
        .filter(Boolean).join('\n');
    }
  }
}

function beginDiscard(targets: readonly GitDiscardTarget[]) {
  if (busy.value || loading.value) {
    return;
  }
  busy.value = true;
  discardTargets.value = targets;
}

function closeDiscard() {
  discardTargets.value = undefined;
  busy.value = false;
}

async function refresh() {
  relatedStatusController?.abort();
  refreshController?.abort();
  const controller = new AbortController();
  refreshController = controller;
  refreshing.value = true;
  error.value = '';
  try {
    const document = await service.get(workspace.value.id, controller.signal);
    if (controller.signal.aborted) {
      return;
    }
    workspace.value = document;
    const state = await service.status(workspace.value.id, { signal: controller.signal });
    if (controller.signal.aborted) {
      return;
    }
    applyStatuses(state);
    pendingStatusIds.clear();
    structureDirty = false;
    historyRefreshKey.value++;
  } catch (cause: unknown) {
    if (!controller.signal.aborted) {
      error.value = String(cause);
    }
  } finally {
    if (refreshController === controller) {
      refreshing.value = false;
    }
  }
}

const diffPending = computed(() => busy.value && (!pendingIndex.value.length
  || pendingIndex.value.some((entry) => entry.projectId === selection.value?.projectId)));

watch([selection, refreshKey, diffPending], async ([selected], [previous]) => {
  if (mergeDraft.dirty.value) {
    return;
  }
  diffLoading.value = !!selected && !diffPending.value;
  if (
    selected?.projectId !== previous?.projectId
    || selected?.path !== previous?.path
    || selected?.staged !== previous?.staged
  ) {
    diff.value = undefined;
  }
  diffError.value = '';
  if (!selected || diffPending.value) {
    return;
  }
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  try {
    const value = await service.diff(
      workspace.value.id,
      selected.projectId,
      selected.path,
      selected.staged,
      controller.signal,
    );
    if (!controller.signal.aborted) {
      diff.value = value;
    }
  } catch (cause: unknown) {
    if (!controller.signal.aborted) {
      diffError.value = String(cause);
    }
  } finally {
    if (!controller.signal.aborted) {
      diffLoading.value = false;
    }
  }
});

async function changed(document: WorkspaceDocument) {
  workspace.value = document;
  await refresh();
}

function selectFile(projectId: string, file: GitFileChange, staged: boolean) {
  if (selection.value?.projectId === projectId && selection.value.path === file.path
    && selection.value.staged === staged) {
    return;
  }
  if (!mergeDraft.confirmDiscard()) {
    return;
  }
  selection.value = { projectId, path: file.path, staged };
}

function closeFile() {
  if (mergeDraft.confirmDiscard()) {
    selection.value = undefined;
  }
}

function openConflict(projectId: string) {
  const status = statuses.value.find((status) => status.projectId === projectId);
  const file = status?.unstaged.find((file) => file.conflict);
  if (file) {
    tab.value = WorkspaceTab.local;
    selectFile(projectId, file, false);
    unstagedSelection.state.replace(fileTreeSelectionKey(projectId, file.path));
  }
}

async function operationChanged(projectId: string, state: WorktreeStatus) {
  const previous = statuses.value.find((status) => status.projectId === projectId)!;
  applyStatuses([{ ...previous, ...state, projectId }]);
  await refresh();
}

function amendRebaseCommit() {
  tab.value = WorkspaceTab.local;
  commitForm.value!.chooseMode(true);
}

function orderedChanges(staged: boolean) {
  const groups = workspaceChangeGroups(
    workspace.value.projects, statuses.value, selectedProjectIds.value, staged,
  );
  return orderGitChanges(groups.map((group) => ({
    worktreePath: group.project.worktreePath,
    files: group.files.filter((file) => changeFilters.includesChange(file, staged)),
  })));
}

function changeDiffIndex(target: GitIndexTarget) {
  const selected = selection.value;
  if (selected) {
    void index(selected.staged, [{ ...target, projectId: selected.projectId }]);
  }
}

async function index(staged: boolean, targets: readonly WorkspaceIndexTarget[]) {
  if (busy.value || loading.value || !targets.length) {
    return;
  }
  const before = orderedChanges(staged);
  const selectionBefore = selection.value;
  const selectionVersionBefore = fileSelectionVersion;
  const scopeBefore = selectedProjectIds.value;
  busy.value = true;
  refreshController?.abort();
  relatedStatusController?.abort();
  pendingIndex.value = targets.map((target) => ({
    projectId: target.projectId,
    paths: gitIndexPendingPaths(target),
  }));
  error.value = '';
  result.value = undefined;
  try {
    const action = staged ? GitIndexAction.unstage : GitIndexAction.stage;
    const outcomes = await Promise.allSettled(targets.map(async (target) => {
      switch (target.scope) {
      case GitIndexScope.hunk:
        return service.changeIndexHunk(workspace.value.id, target.projectId, { ...target, action });
      case GitIndexScope.selection:
        return service.changeIndexSelection(
          workspace.value.id, target.projectId, { ...target, action },
        );
      case GitIndexScope.file:
        return service.changeIndex(workspace.value.id, target.projectId, target.path, action);
      case GitIndexScope.paths:
        return service.changeIndexPaths(workspace.value.id, target.projectId, target.paths, action);
      default:
        return service.changeAllIndex(
          workspace.value.id,
          target.projectId,
          action,
          target.scope === GitIndexScope.directory ? target.path : undefined,
        );
      }
    }));
    if (focusController.signal.aborted) {
      return;
    }
    const completed: WorkspaceChangesSnapshot[] = [];
    const failedIds: string[] = [];
    const failures: string[] = [];
    outcomes.forEach((outcome, position) => {
      if (outcome.status === 'fulfilled') {
        completed.push(outcome.value);
      } else {
        const projectId = targets[position].projectId;
        const project = workspace.value.projects.find((item) => item.id === projectId)!;
        failedIds.push(projectId);
        failures.push(`${project.name}: ${String(outcome.reason)}`);
      }
    });
    const advance = !failures.length && selection.value === selectionBefore
      && fileSelectionVersion === selectionVersionBefore
      && selectedProjectIds.value === scopeBefore;
    let headChanged = false;
    const updates = completed.map((state) => {
      const previous = statuses.value.find((status) => status.projectId === state.projectId);
      const metadataStale = !previous || !!previous.error || staleMetadataIds.has(state.projectId)
        || previous.head !== state.head
        || previous.baselineCommit !== state.baselineCommit;
      if (metadataStale) {
        staleMetadataIds.add(state.projectId);
      }
      const baseAmendBlockedReason = metadataStale
        ? t('workspace.waitingStatus')
        : previous.baseAmendBlockedReason;
      headChanged ||= previous?.head !== state.head;
      return {
        ...state,
        headMessage: metadataStale ? undefined : previous.headMessage,
        aheadCount: metadataStale ? undefined : previous.aheadCount,
        baseAmendBlockedReason,
        amendBlockedReason: baseAmendBlockedReason ?? state.amendBlockedReason,
        submodulePaths: state.submodulePaths ?? previous?.submodulePaths,
      };
    });
    applyStatuses(updates, false);
    const selectedHunkRemains = targets.some((target) =>
      (target.scope === GitIndexScope.hunk || target.scope === GitIndexScope.selection)
      && selectionBefore?.projectId === target.projectId && selectionBefore.path === target.path
      && completed.some((state) => state.projectId === target.projectId
        && (staged ? state.staged : state.unstaged).some((file) => file.path === target.path)));
    if (advance && !selectedHunkRemains) {
      const next = nextChangeAfterIndex(before, orderedChanges(staged), targets.map((target) => ({
        ...target,
        worktreePath: workspace.value.projects.find((item) => item.id === target.projectId)!
          .worktreePath,
        action,
      })));
      const nextProject = next && workspace.value.projects.find(
        (item) => item.worktreePath === next.worktreePath,
      )!;
      selection.value = next && nextProject
        ? { projectId: nextProject.id, path: next.file.path, staged }
        : undefined;
      const sourceSelection = staged ? stagedSelection : unstagedSelection;
      sourceSelection.state.replace(next && nextProject
        ? fileTreeSelectionKey(nextProject.id, next.file.path)
        : undefined);
    }
    if (headChanged) {
      historyRefreshKey.value++;
    }
    if (failedIds.length) {
      error.value = failures.join('\n');
      try {
        applyStatuses(await service.status(workspace.value.id, {
          projectIds: failedIds,
          signal: focusController.signal,
        }));
      } catch (refreshError: unknown) {
        if (!focusController.signal.aborted) {
          applyStatuses(failedIds.map((projectId) => ({
            projectId,
            staged: [],
            unstaged: [],
            indexFingerprint: 'unavailable',
            error: String(refreshError),
          })));
          error.value += `\n${t('workspace.refreshTargetFailed', { error: String(refreshError) })}`;
        }
      }
    }
    if (!focusController.signal.aborted) {
      void refreshRelatedStatuses(completed);
    }
  } finally {
    pendingIndex.value = [];
    busy.value = false;
  }
}

async function commit(projectIds: string[], input: GitCommitInput) {
  busy.value = true;
  refreshController?.abort();
  relatedStatusController?.abort();
  error.value = '';
  result.value = undefined;
  try {
    result.value = await service.commit(workspace.value.id, {
      projectIds,
      ...input,
      expected: statuses.value.map((status) => ({
        projectId: status.projectId,
        head: status.head,
        baselineCommit: status.baselineCommit,
        indexFingerprint: status.indexFingerprint,
      })),
    });
    if (!result.value.failed) {
      commitForm.value!.finishSubmission(!!input.noEdit);
    }
    await refresh();
  } catch (cause: unknown) {
    await refresh();
    error.value = String(cause);
  } finally {
    busy.value = false;
  }
}

// Deletion invalidates workspace data without changing the current route or page instance.
watch(app.deletionVersion, () => {
  void refresh();
});

const focusController = new AbortController();
onMounted(() => {
  void refresh();
  window.addEventListener(
    'focus',
    () => {
      if (!busy.value && !refreshing.value) {
        void refresh();
      }
    },
    { signal: focusController.signal },
  );
});
onUnmounted(() => {
  refreshController?.abort();
  relatedStatusController?.abort();
  focusController.abort();
});
</script>
<template>
  <main
    class="workspace-page"
    :class="{ expanded }"
  >
    <workspace-outline
      ref="outline"
      v-model:expanded="expanded"
      :selected="selectedProjectIds"
      :workspace="workspace"
      :statuses="statuses"
      :service="service"
      :busy="busy"
      @select="selectProject"
      @changed="changed"
    />
    <section class="workarea ws-panel">
      <header class="mainbar">
        <button
          :class="{ active: tab === WorkspaceTab.local }"
          @click="tab = WorkspaceTab.local"
        >
          {{ t('git.localChanges') }}
        </button><button
          :class="{ active: tab === WorkspaceTab.history }"
          @click="tab = WorkspaceTab.history"
        >
          {{ t('git.allCommits') }}
        </button><span class="scope muted">{{
          tab === WorkspaceTab.local ? scopeName : t('workspace.historyScope', { scope: scopeName })
        }}</span><button
          class="ws-icon"
          :disabled="busy || refreshing || historyLoading"
          :aria-label="t('workspace.refresh')"
          @click="refresh"
        >
          {{ refreshing || historyLoading ? '…' : '↻' }}
        </button>
      </header>
      <git-operation-bar
        v-for="entry in operations"
        :key="entry.project.id"
        :repo="entry.repo"
        :operation="entry.operation"
        :name="grouped ? entry.project.name : undefined"
        :conflicts="entry.status.unstaged.filter((file) => file.conflict).length"
        :can-amend="!grouped && !entry.status.amendBlockedReason"
        :disabled="busy || loading"
        @busy="busy = $event"
        @changed="operationChanged(entry.project.id, $event)"
        @resolve="openConflict(entry.project.id)"
        @amend="amendRebaseCommit"
      />
      <p
        v-if="error"
        class="ws-error"
        role="alert"
      >
        {{ error }}
      </p>
      <div
        v-if="result"
        class="commit-result"
        role="status"
      >
        <span>{{ t('workspace.commitResult', {
          committed: result.committed.length, skipped: result.skipped.length,
        }) }}</span>
        <p
          v-if="result.failed"
          class="ws-error"
          role="alert"
        >
          {{
            workspace.projects.find((project) => project.id === result!.failed!.projectId)?.name
          }}: {{ result.failed.error }}
        </p>
        <button
          class="ws-icon"
          :aria-label="t('workspace.closeCommitResult')"
          @click="result = undefined"
        >
          ×
        </button>
      </div>
      <split-pane
        v-show="tab === WorkspaceTab.local"
        v-model="columns"
        class="workspace-content"
      >
        <template #first>
          <split-pane
            v-model="changeRows"
            vertical
            class="local-lists"
          >
            <template #first>
              <workspace-change-list
                :workspace="workspace"
                :project-ids="selectedProjectIds"
                :statuses="statuses"
                :staged="false"
                :selected="selection"
                :selection="unstagedSelection"
                :pending-index="pendingIndex"
                :busy="busy"
                :loading="loading"
                @select="(projectId, file) => selectFile(projectId, file, false)"
                @index="index(false, $event)"
                @discard="beginDiscard"
              />
            </template><template #second>
              <workspace-change-list
                :workspace="workspace"
                :project-ids="selectedProjectIds"
                :statuses="statuses"
                staged
                :selected="selection"
                :selection="stagedSelection"
                :pending-index="pendingIndex"
                :busy="busy"
                :loading="loading"
                @select="(projectId, file) => selectFile(projectId, file, true)"
                @index="index(true, $event)"
              />
            </template>
          </split-pane>
        </template>
        <template #second>
          <div class="editor-column">
            <div class="diff-area ws-shared">
              <git-file-diff
                v-if="selection"
                :repo="diffRepo"
                :path="diffTitle"
                :diff="diff"
                :index-path="selection.path"
                :index-action="selection.staged ? GitIndexAction.unstage : GitIndexAction.stage"
                :index-disabled="busy || loading || diffLoading"
                :review-source="reviewSource"
                :error="diffError"
                @close="closeFile"
                @change-index="changeDiffIndex"
                @conflict-changed="refresh"
              />
              <div
                v-else
                class="empty-editor"
              >
                <span>◇</span>
                <p>{{ t('workspace.selectFile') }}</p>
              </div>
            </div>
            <workspace-commit-form
              ref="commit-form"
              :workspace="workspace"
              :statuses="statuses"
              :selected="selectedProjectIds"
              :busy="busy"
              :loading="loading || !statusesReady"
              :result="result"
              :error="error"
              @submit="commit"
            />
          </div>
        </template>
      </split-pane>
      <template v-if="tab === WorkspaceTab.history">
        <p
          v-if="historyError"
          class="ws-error"
          role="alert"
        >
          {{ historyError }}
        </p>
        <div
          v-if="visibleHistoryErrors.length"
          class="history-errors"
        >
          <details>
            <summary class="muted">
              {{ t('workspace.historyErrorCount', visibleHistoryErrors.length) }}
            </summary>
            <p
              v-for="entry in visibleHistoryErrors"
              :key="entry.projectId"
              class="ws-error"
            >
              {{ workspace.projects.find((project) => project.id === entry.projectId)?.name }}:
              {{ entry.error }}
            </p>
          </details>
        </div>
        <split-pane
          v-model="rows"
          vertical
          class="workspace-content"
        >
          <template #first>
            <workspace-history
              :model-value="selectedCommits"
              :workspace="workspace"
              :commits="visibleCommits"
              :show-project-names="grouped"
              :loading="historyLoading"
              :ready="historyReady"
              @update:model-value="selectHistoryCommits"
            />
          </template><template #second>
            <workspace-commit-detail
              v-if="detailCommit && commitProject && !selectionError"
              :key="commitProject.id"
              :project="commitProject"
              :sha="detailCommit.sha"
              :base-sha="comparisonBase"
              :git-service="app.gitService"
            />
            <div
              v-else
              class="ws-empty"
            >
              {{ selectionError ?? t('workspace.selectCommit') }}
            </div>
          </template>
        </split-pane>
      </template>
    </section>
    <section
      v-if="expanded"
      class="graph-drawer ws-panel"
    >
      <header>
        <strong>{{ t('workspace.graph') }}</strong>
      </header>
      <workspace-project-graph
        :workspace="workspace"
        :selected="selectedProjectIds"
        :statuses="statuses"
        @select="selectProject"
        @edit="outline!.edit($event)"
        @contextmenu="(event, id) => outline!.menu(event, id)"
      />
    </section>
  </main>
  <git-discard-dialog
    v-if="discardTargets"
    :git="app.gitService"
    :targets="discardTargets"
    :refresh="refresh"
    @close="closeDiscard"
  />
</template>
<style scoped lang="less">
.workspace-page {
  --outline-width: 19em;
  position: relative;
  display: grid;
  grid-template-columns: var(--outline-width) minmax(0, 1fr);
  gap: 0.8em;
  flex: 1;
  min-height: 0;
}
.workarea {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0.7em;
}
.mainbar {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--ws-line);
  flex-shrink: 0;
  gap: 0.3em;
}
.mainbar > button:not(.ws-icon) {
  padding: 0.65em 0.85em;
  border-radius: 0;
  border-bottom: 2px solid transparent;
}
.mainbar > button.active {
  border-bottom-color: var(--ws-blue);
  font-weight: 600;
}
.scope {
  margin-left: auto;
  font-size: 0.8em;
}
.workspace-content {
  flex: 1;
  min-height: 0;
}
.local-lists {
  height: 100%;
}
.local-lists :deep(.change-list) {
  height: 100%;
}
.editor-column {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.diff-area {
  flex: 1;
  min-height: 0;
}
.empty-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 0.5em;
  color: var(--ws-muted);
}
.empty-editor > span {
  font-size: 3em;
  color: var(--ws-line);
}
.graph-drawer {
  position: absolute;
  z-index: 20;
  top: 4.8em;
  bottom: 1em;
  left: var(--outline-width);
  right: 30%;
  display: flex;
  flex-direction: column;
  padding: 1em;
  background: var(--ws-side);
  box-shadow: 0.8em 0.5em 2em #242a3420;
}
.graph-drawer header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.8em;
  padding: 0.2em 0.3em 0.8em;
}
.graph-drawer strong {
  font-size: 0.95em;
  font-weight: 500;
}
.expanded :deep(.outline-toggle) {
  left: calc(70% - 1em);
  color: var(--ws-blue);
}
.commit-result {
  display: flex;
  align-items: center;
  gap: 0.5em;
  border-bottom: 1px solid var(--ws-line);
  padding: 0.5em;
  color: var(--ws-green);
}
.commit-result .ws-icon {
  margin-left: auto;
}
.history-errors {
  padding: 0.4em;
  font-size: 0.85em;
}
</style>
