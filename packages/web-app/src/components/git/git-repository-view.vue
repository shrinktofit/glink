<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, onBeforeUnmount, onMounted, provide, ref, watch, onWatcherCleanup } from 'vue';
import { GitIndexAction } from '@glink/protocol/git';
import type {
  FileDiffResponse,
  ChangesSnapshot,
  GitCommitInput,
  GitFileChange,
  RepositoryOverview,
  WorktreeStatus,
  GitCheckoutInput,
  GitCheckoutResult,
  GitCommit,
  GitReplayOperation,
  GitReplayResult,
  GitCreateBranchResult,
  GitOperationResult,
} from '@glink/protocol/git';
import { GitRepoService, gitRepoServiceKey } from '../../git/git-repo-service.js';
import {
  gitIndexPendingPaths,
  GitIndexScope,
  type GitIndexTarget,
} from '../../git/git-index-target.js';
import { nextChangeAfterIndex, orderGitChanges } from '../../git/git-index-selection.js';
import { useChangeListFilterStore } from '../../ui-state/change-list-filter-store.ts';
import { createFileTreeSelection, fileTreeSelectionKey } from '../file-tree-selection.js';
import SplitPane from '../split-pane.vue';
import GitHistoryView from './git-history-view.vue';
import GitLocalChangesView from './git-local-changes-view.vue';
import GitCheckoutDialog from './git-checkout-dialog.vue';
import BranchDeleteDialog from './branch-delete-dialog.vue';
import BranchPushDialog from './branch-push-dialog.vue';
import BranchCreateDialog from './branch-create-dialog.vue';
import CommitReplayDialog from './commit-replay-dialog.vue';
import CommitResetDialog from './commit-reset-dialog.vue';
import CommitSquashDialog from './commit-squash-dialog.vue';
import GitRepositorySidebar from './git-repository-sidebar.vue';
import GitOperationBar from './git-operation-bar.vue';
import GitDiscardDialog from './git-discard-dialog.vue';
import type { GitDiscardTarget } from '../../git/git-discard-target.ts';
import { provideMergeDraftGuard } from '../../git/merge-draft-guard.ts';
import { useWorktreeModifications } from '../../git/use-worktree-modifications.ts';
import { GitView } from './git-navigation.js';
import { provideReviewScope } from '../../review/review-scope.js';
import { ReviewComparison, ReviewScopeKind, type ReviewSource } from '../../review/review-types.js';

const { t } = useI18n();

const props = withDefaults(defineProps<{
  repo: GitRepoService;
  canGoBack: boolean;
  metadataRefreshKey?: number;
}>(), { metadataRefreshKey: 0 });
const emit = defineEmits<{
  openRepository: [path: string];
  back: [];
  ready: [worktreePath: string];
}>();
const repo = props.repo;
provide(gitRepoServiceKey, repo);
const mergeDraft = provideMergeDraftGuard();

const view = ref(GitView.history);
const sidebarWidth = ref(0.15);
const overview = ref<RepositoryOverview>();
watch(overview, (repository) => {
  if (repository) {
    emit('ready', repository.rootPath);
  }
}, { once: true });
const status = ref<WorktreeStatus>({ staged: [], unstaged: [], indexFingerprint: 'unavailable' });
const statusReady = ref(false);
const refreshing = ref(false);
const loading = computed(() => refreshing.value && !statusReady.value);
const busy = ref(false);
const fetching = ref(false);
const pendingIndexPaths = ref<readonly string[]>([]);
const error = ref('');
const overviewError = ref('');
const refreshKey = ref(0);
const historyRefreshKey = ref(0);
const selectedCommits = ref<string[]>([]);
const checkoutTarget = ref<string>();
const checkoutBranchName = ref<string>();
const branchToCreate = ref<string>();
const replaySelection = ref<{ operation: GitReplayOperation; commits: GitCommit[] }>();
const resetTarget = ref<string>();
const squashSelection = ref<readonly GitCommit[]>();
const branchToDelete = ref<string>();
const branchToPush = ref<string>();
const discardTargets = ref<readonly GitDiscardTarget[]>();
const selectedFile = ref<{ file: Pick<GitFileChange, 'path'>; staged: boolean }>();
const unstagedSelection = createFileTreeSelection(['']);
const stagedSelection = createFileTreeSelection(['']);
const changeFilters = useChangeListFilterStore();
let fileSelectionVersion = 0;
watch([
  () => unstagedSelection.state.selectedKeys,
  () => unstagedSelection.state.current,
  () => stagedSelection.state.selectedKeys,
  () => stagedSelection.state.current,
], () => fileSelectionVersion++, { flush: 'sync' });
const diff = ref<FileDiffResponse>();
const diffLoading = ref(false);
const diffError = ref('');
const summary = ref('');
const description = ref('');
const amend = ref(false);
const lifecycle = new AbortController();
let controller: AbortController | undefined;
let metadataController: AbortController | undefined;
let metadataDirty = false;
let overviewDirty = false;

const changeCount = computed(() => new Set([
  ...status.value.staged.map((file) => file.path),
  ...status.value.unstaged.map((file) => file.path),
]).size);
const worktreeModifications = useWorktreeModifications(
  repo.gitService, () => overview.value?.worktrees ?? [],
);
const sidebarModifications = computed(() => {
  const current = overview.value?.worktrees.find((worktree) => worktree.current);
  if (!current || !statusReady.value) {
    return worktreeModifications.value;
  }
  return {
    ...worktreeModifications.value,
    [current.path]: { modified: changeCount.value > 0 },
  };
});
const references = computed(() => overview.value
  ? [
    ...overview.value.branches.map((entry) => ({ ...entry, ref: `refs/heads/${entry.name}` })),
    ...overview.value.tags.map((entry) => ({ ...entry, ref: `refs/tags/${entry.name}` })),
    ...overview.value.remotes.flatMap((remote) => remote.branches.map((entry) => ({
      ...entry,
      ref: `refs/remotes/${entry.name}`,
    }))),
  ]
  : []);
const reviewScope = computed(() => ({
  kind: ReviewScopeKind.worktree,
  id: repo.repoPath,
  name: repo.repoPath.replaceAll('\\', '/').split('/').at(-1)!,
}));
provideReviewScope(reviewScope, ({ source }) => {
  if (!mergeDraft.confirmDiscard()) {
    return;
  }
  if (source.comparison === ReviewComparison.commit) {
    selectCommit(source.commit!, source.baseCommit);
  } else {
    view.value = GitView.localChanges;
    const staged = source.comparison === ReviewComparison.staged;
    selectedFile.value = { file: { path: source.path }, staged };
    const selection = staged ? stagedSelection : unstagedSelection;
    selection.state.replace(fileTreeSelectionKey('', source.path));
  }
});
const reviewSource = computed<ReviewSource | undefined>(() => selectedFile.value
  ? {
    worktreePath: repo.repoPath,
    projectName: reviewScope.value.name,
    path: selectedFile.value.file.path,
    comparison: selectedFile.value.staged ? ReviewComparison.staged : ReviewComparison.unstaged,
    head: status.value.head,
  }
  : undefined);

function applyStatus(state: WorktreeStatus) {
  status.value = state;
  statusReady.value = true;
  const selected = selectedFile.value;
  if (selected) {
    const files = selected.staged ? state.staged : state.unstaged;
    if (!mergeDraft.dirty.value && !files.some((file) => file.path === selected.file.path)) {
      selectedFile.value = undefined;
    }
  }
  refreshKey.value++;
}

async function refreshMetadata() {
  const request = new AbortController();
  metadataController = request;
  try {
    const [state, repository] = await Promise.all([
      metadataDirty ? repo.getWorktreeStatus(request.signal) : undefined,
      repo.getRepositoryOverview(request.signal),
    ]);
    if (!request.signal.aborted) {
      if (state) {
        applyStatus(state);
        metadataDirty = false;
      }
      overview.value = repository;
      overviewDirty = false;
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      overviewError.value = String(cause);
    }
  }
}

async function refresh() {
  metadataController?.abort();
  controller?.abort();
  const request = new AbortController();
  controller = request;
  refreshing.value = true;
  overviewError.value = '';
  try {
    const results = await Promise.allSettled([
      repo.getWorktreeStatus(request.signal),
      repo.getRepositoryOverview(request.signal),
    ]);
    if (request.signal.aborted) {
      return;
    }
    const [worktreeResult, overviewResult] = results;
    if (worktreeResult.status === 'fulfilled') {
      applyStatus(worktreeResult.value);
      metadataDirty = false;
      error.value = '';
    } else {
      error.value = String(worktreeResult.reason);
    }
    if (overviewResult.status === 'fulfilled') {
      overview.value = overviewResult.value;
      overviewDirty = false;
    } else {
      overviewError.value = String(overviewResult.reason);
    }
    historyRefreshKey.value++;
  } finally {
    if (controller === request) {
      refreshing.value = false;
    }
  }
}

async function fetchRemote(remote?: string) {
  if (fetching.value || busy.value || loading.value) {
    return;
  }
  fetching.value = true;
  controller?.abort();
  metadataController?.abort();
  overviewError.value = '';
  try {
    await repo.fetch(remote);
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      overviewError.value = String(cause);
    }
  } finally {
    if (!lifecycle.signal.aborted) {
      metadataController?.abort();
      await refreshMetadata();
      historyRefreshKey.value++;
      fetching.value = false;
    }
  }
}

async function changeIndex(target: GitIndexTarget, action: GitIndexAction) {
  if (busy.value || loading.value) {
    return;
  }
  const staged = action === GitIndexAction.unstage;
  const selectionBefore = selectedFile.value;
  const selectionVersionBefore = fileSelectionVersion;
  const before = orderGitChanges([{
    worktreePath: repo.repoPath,
    files: (staged ? status.value.staged : status.value.unstaged)
      .filter((file) => changeFilters.includesChange(file, staged)),
  }]);
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  pendingIndexPaths.value = gitIndexPendingPaths(target) ?? before.map((entry) => entry.file.path);
  error.value = '';
  try {
    let state: ChangesSnapshot;
    switch (target.scope) {
    case GitIndexScope.hunk:
      state = await repo.changeIndexHunk({ ...target, action });
      break;
    case GitIndexScope.selection:
      state = await repo.changeIndexSelection({ ...target, action });
      break;
    case GitIndexScope.file:
      state = await repo.changeIndex(target.path, action);
      break;
    case GitIndexScope.paths:
      state = await repo.changeIndexPaths(target.paths, action);
      break;
    default:
      state = await repo.changeAllIndex(action,
        target.scope === GitIndexScope.directory ? target.path : undefined);
    }
    if (lifecycle.signal.aborted) {
      return;
    }
    const headChanged = status.value.head !== state.head;
    metadataDirty ||= headChanged;
    overviewDirty ||= headChanged || !!state.submodulePaths
      || status.value.branch !== state.branch;
    const advance = selectedFile.value === selectionBefore
      && fileSelectionVersion === selectionVersionBefore;
    applyStatus({ ...state, headMessage: headChanged ? undefined : status.value.headMessage });
    if (advance && ((target.scope !== GitIndexScope.hunk
      && target.scope !== GitIndexScope.selection)
    || !(staged ? state.staged : state.unstaged).some((file) => file.path === target.path))) {
      const after = orderGitChanges([{
        worktreePath: repo.repoPath,
        files: (staged ? state.staged : state.unstaged)
          .filter((file) => changeFilters.includesChange(file, staged)),
      }]);
      const next = nextChangeAfterIndex(before, after, [{
        ...target,
        worktreePath: repo.repoPath,
        action,
      }]);
      selectedFile.value = next ? { file: next.file, staged } : undefined;
      const sourceSelection = staged ? stagedSelection : unstagedSelection;
      sourceSelection.state.replace(next ? fileTreeSelectionKey('', next.file.path) : undefined);
    }
    if (headChanged) {
      historyRefreshKey.value++;
    }
    if (metadataDirty || overviewDirty) {
      void refreshMetadata();
    }
  } catch (cause: unknown) {
    if (lifecycle.signal.aborted) {
      return;
    }
    error.value = cause instanceof Error ? cause.message : String(cause);
    try {
      applyStatus(await repo.getWorktreeStatus(lifecycle.signal));
      metadataDirty = false;
    } catch (refreshError: unknown) {
      error.value += `\n${t('git.refreshFailed', { error: String(refreshError) })}`;
      statusReady.value = false;
    }
  } finally {
    pendingIndexPaths.value = [];
    busy.value = false;
  }
}

async function commit(input: GitCommitInput) {
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  error.value = '';
  try {
    await repo.commit(input);
    if (lifecycle.signal.aborted) {
      return;
    }
    if (!input.noEdit) {
      summary.value = '';
      description.value = '';
    }
    amend.value = false;
    await refresh();
  } catch (cause: unknown) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

watch([selectedFile, refreshKey, busy], async ([selected], [previous]) => {
  if (mergeDraft.dirty.value) {
    return;
  }
  diffLoading.value = !!selected && !busy.value;
  if (selected?.file.path !== previous?.file.path || selected?.staged !== previous?.staged) {
    diff.value = undefined;
  }
  diffError.value = '';
  if (!selected || busy.value) {
    return;
  }
  const request = new AbortController();
  onWatcherCleanup(() => request.abort());
  try {
    const result = await repo.getFileDiff(selected.file.path, selected.staged, request.signal);
    if (!request.signal.aborted) {
      diff.value = result;
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      diffError.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!request.signal.aborted) {
      diffLoading.value = false;
    }
  }
});

function selectFile(file: GitFileChange, staged: boolean) {
  if (selectedFile.value?.file.path === file.path && selectedFile.value.staged === staged) {
    return;
  }
  if (!mergeDraft.confirmDiscard()) {
    return;
  }
  selectedFile.value = { file, staged };
}

function closeFile() {
  if (mergeDraft.confirmDiscard()) {
    selectedFile.value = undefined;
  }
}

function openConflict() {
  const file = status.value.unstaged.find((file) => file.conflict);
  if (file) {
    view.value = GitView.localChanges;
    selectFile(file, false);
    unstagedSelection.state.replace(fileTreeSelectionKey('', file.path));
  }
}

async function operationChanged(state: WorktreeStatus) {
  amend.value = false;
  applyStatus(state);
  overviewDirty = true;
  historyRefreshKey.value++;
  await refreshMetadata();
}

function amendRebaseCommit() {
  view.value = GitView.localChanges;
  amend.value = true;
}

function selectCommit(sha: string, baseCommit?: string) {
  selectedCommits.value = baseCommit ? [sha, baseCommit] : [sha];
  view.value = GitView.history;
}

function beginDiscard(targets: readonly GitDiscardTarget[]) {
  if (busy.value || fetching.value || loading.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  discardTargets.value = targets;
}

function closeDiscard() {
  discardTargets.value = undefined;
  busy.value = false;
}

function beginCheckout(sha: string) {
  if (busy.value || fetching.value || loading.value || !statusReady.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  checkoutBranchName.value = undefined;
  checkoutTarget.value = sha;
}

function beginBranchCheckout(name: string) {
  if (busy.value || fetching.value || loading.value || !statusReady.value) {
    return;
  }
  const branch = overview.value?.branches.find((branch) => branch.name === name);
  if (!branch) {
    overviewError.value = t('historyActions.branchMissing', { branch: name });
    return;
  }
  beginCheckout(branch.sha);
  checkoutBranchName.value = name;
}

function beginBranchCreation(sha: string) {
  if (busy.value || fetching.value || loading.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  branchToCreate.value = sha;
}

function branchCreated(result: GitCreateBranchResult) {
  if (result.checkout) {
    checkedOut(result.checkout);
  }
}

function closeBranchCreation() {
  branchToCreate.value = undefined;
  busy.value = false;
}

function beginReplay(operation: GitReplayOperation, commits: GitCommit[]) {
  if (busy.value || fetching.value || loading.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  replaySelection.value = { operation, commits };
}

function replayApplied(result: GitReplayResult) {
  if (result.committed) {
    amend.value = false;
    selectCommit(result.head);
  }
}

function closeReplay() {
  replaySelection.value = undefined;
  busy.value = false;
}

function beginSquash(commits: GitCommit[]) {
  if (busy.value || fetching.value || loading.value || commits.length < 2) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  squashSelection.value = commits;
}

async function refreshAfterSquash(result?: GitOperationResult) {
  amend.value = false;
  if (result) {
    await operationChanged(result.status);
    if (result.status.operation) {
      view.value = GitView.localChanges;
      error.value = result.error ?? '';
      openConflict();
    } else if (!result.error && result.status.head) {
      selectCommit(result.status.head);
    }
  } else {
    await refresh();
  }
}

function closeSquash() {
  squashSelection.value = undefined;
  busy.value = false;
}

function beginReset(sha: string) {
  if (busy.value || fetching.value || loading.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  resetTarget.value = sha;
}

function headReset(head: string) {
  amend.value = false;
  selectCommit(head);
}

function closeReset() {
  resetTarget.value = undefined;
  busy.value = false;
}

function beginBranchDeletion(branch: string) {
  if (busy.value || loading.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  branchToDelete.value = branch;
}

function referencesChanged() {
  overviewError.value = '';
  void refreshMetadata();
  historyRefreshKey.value++;
}

function closeBranchDeletion() {
  branchToDelete.value = undefined;
  busy.value = false;
}

function beginBranchPush(branch: string) {
  if (busy.value || fetching.value || loading.value) {
    return;
  }
  busy.value = true;
  controller?.abort();
  metadataController?.abort();
  branchToPush.value = branch;
}

function closeBranchPush() {
  branchToPush.value = undefined;
  busy.value = false;
}

function executeCheckout(input: GitCheckoutInput) {
  return checkoutBranchName.value
    ? repo.checkoutBranch({ ...input, branch: checkoutBranchName.value })
    : repo.checkoutDetached(input);
}

function refreshAfterHeadOperation() {
  // A failed batch may already have moved HEAD; never reuse an old amend mode after a write.
  amend.value = false;
  return refresh();
}

function checkedOut(result: GitCheckoutResult) {
  // A previous amend draft must not silently amend a different HEAD after checkout.
  amend.value = false;
  selectCommit(result.head);
}

function closeCheckout() {
  checkoutTarget.value = undefined;
  checkoutBranchName.value = undefined;
  busy.value = false;
}

function refreshOnFocus() {
  if (!busy.value && !fetching.value && !refreshing.value) {
    void refresh();
  }
}

watch(() => props.metadataRefreshKey, () => {
  if (!statusReady.value) {
    void refresh();
    return;
  }
  controller?.abort();
  metadataController?.abort();
  overviewError.value = '';
  void refreshMetadata();
});

onMounted(() => {
  void refresh();
  window.addEventListener('focus', refreshOnFocus);
});
onBeforeUnmount(() => {
  lifecycle.abort();
  metadataController?.abort();
  controller?.abort();
  window.removeEventListener('focus', refreshOnFocus);
});
</script>

<template>
  <split-pane
    v-model="sidebarWidth"
    class="repository-view"
    :min="0.1"
    :max="0.35"
  >
    <template #first>
      <git-repository-sidebar
        v-model="view"
        :overview="overview"
        :repo-path="repo.repoPath"
        :change-count="changeCount"
        :modifications="sidebarModifications"
        :busy="busy || loading"
        :fetching="fetching"
        :error="overviewError"
        :can-go-back="canGoBack"
        @refresh="refresh"
        @open-repository="emit('openRepository', $event)"
        @back="emit('back')"
        @select-commit="selectCommit"
        @delete-branch="beginBranchDeletion"
        @push-branch="beginBranchPush"
        @checkout-branch="beginBranchCheckout"
        @fetch="fetchRemote"
      />
    </template>
    <template #second>
      <div class="repository-content">
        <git-operation-bar
          v-if="status.operation"
          :repo="repo"
          :operation="status.operation"
          :conflicts="status.unstaged.filter((file) => file.conflict).length"
          :can-amend="!status.amendBlockedReason"
          :disabled="busy || loading"
          @busy="busy = $event"
          @changed="operationChanged"
          @resolve="openConflict"
          @amend="amendRebaseCommit"
        />
        <git-history-view
          v-show="view === GitView.history"
          v-model="selectedCommits"
          :refresh-key="historyRefreshKey"
          :references="references"
          :worktrees="overview?.worktrees ?? []"
          :checkout-disabled="busy || loading || !statusReady"
          :head="status.head"
          :branch="status.branch"
          @checkout="beginCheckout"
          @open-worktree="emit('openRepository', $event)"
          @delete-branch="beginBranchDeletion"
          @push-branch="beginBranchPush"
          @checkout-branch="beginBranchCheckout"
          @create-branch="beginBranchCreation"
          @replay="beginReplay"
          @reset="beginReset"
          @squash="beginSquash"
        />
        <git-local-changes-view
          v-show="view === GitView.localChanges"
          v-model:summary="summary"
          v-model:description="description"
          v-model:amend="amend"
          :repo="repo"
          :status="status"
          :status-ready="statusReady"
          :selected="selectedFile"
          :unstaged-selection="unstagedSelection"
          :staged-selection="stagedSelection"
          :pending-paths="pendingIndexPaths"
          :diff="diff"
          :diff-loading="diffLoading"
          :review-source="reviewSource"
          :diff-error="diffError"
          :error="error"
          :busy="busy"
          :loading="loading"
          @select="selectFile"
          @close="closeFile"
          @change-index="changeIndex"
          @commit="commit"
          @conflict-changed="refresh"
          @discard="beginDiscard"
        />
      </div>
    </template>
  </split-pane>
  <branch-delete-dialog
    v-if="branchToDelete"
    :branch="branchToDelete"
    @deleted="referencesChanged"
    @close="closeBranchDeletion"
  />
  <git-discard-dialog
    v-if="discardTargets"
    :git="repo.gitService"
    :targets="discardTargets"
    :refresh="refresh"
    @close="closeDiscard"
  />
  <branch-push-dialog
    v-if="branchToPush"
    :branch="branchToPush"
    :remotes="overview?.remotes ?? []"
    @changed="referencesChanged"
    @close="closeBranchPush"
  />
  <git-checkout-dialog
    v-if="checkoutTarget"
    :target="checkoutTarget"
    :branch="checkoutBranchName"
    :execute="executeCheckout"
    @checked-out="checkedOut"
    @changed="refreshAfterHeadOperation"
    @close="closeCheckout"
  />
  <branch-create-dialog
    v-if="branchToCreate"
    :target="branchToCreate"
    @created="branchCreated"
    @changed="refreshAfterHeadOperation"
    @close="closeBranchCreation"
  />
  <commit-replay-dialog
    v-if="replaySelection"
    :operation="replaySelection.operation"
    :commits="replaySelection.commits"
    @applied="replayApplied"
    @changed="refreshAfterHeadOperation"
    @close="closeReplay"
  />
  <commit-reset-dialog
    v-if="resetTarget"
    :target="resetTarget"
    :branch="status.branch"
    @reset="headReset"
    @changed="refreshAfterHeadOperation"
    @close="closeReset"
  />
  <commit-squash-dialog
    v-if="squashSelection"
    :commits="squashSelection"
    :branch="status.branch"
    :refresh="refreshAfterSquash"
    @close="closeSquash"
  />
</template>

<style scoped lang="less">
.repository-view { height: 100dvh;
  min-height: 30em;
  color: var(--text);
  background: var(--surface);
  }
.repository-content { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.repository-content > .local-changes, .repository-content > :deep(.history-view) { flex: 1;
  min-height: 0;
  }
</style>
