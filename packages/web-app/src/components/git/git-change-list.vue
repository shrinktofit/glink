<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, provide } from 'vue';
import { GitIndexAction, type GitFileChange } from '@glink/protocol/git';
import DiffTree from '../diff-tree.vue';
import GitTestFilesToggle from './git-test-files-toggle.vue';
import GitConflictList from './git-conflict-list.vue';
import { isTestRelatedFile } from '../../git/is-test-related-file.ts';
import { useChangeListFilterStore } from '../../ui-state/change-list-filter-store.ts';
import { gitRepoServiceKey } from '../../git/git-repo-service.js';
import { gitChangesTreeStateKey } from '../../git/git-changes-tree-state-key.js';
import { GitIndexScope, type GitIndexTarget } from '../../git/git-index-target.js';
import type { GitDiscardTarget } from '../../git/git-discard-target.ts';
import { fileTreeSelectionScopeKey, type FileTreeSelectionScope } from '../file-tree-selection.js';

const { t } = useI18n();

const props = defineProps<{
  items: GitFileChange[];
  staged: boolean;
  selectedPath?: string;
  selection: FileTreeSelectionScope;
  pendingPaths: readonly string[];
  busy: boolean;
  loading: boolean;
  ready: boolean;
}>();
const emit = defineEmits<{
  select: [file: GitFileChange];
  changeIndex: [target: GitIndexTarget, action: GitIndexAction];
  discard: [targets: readonly GitDiscardTarget[]];
}>();
const action = computed(() => props.staged ? GitIndexAction.unstage : GitIndexAction.stage);
const repo = inject(gitRepoServiceKey)!;
provide(fileTreeSelectionScopeKey, props.selection);
const filters = useChangeListFilterStore();
const conflicts = computed(() => props.items.filter((file) => file.conflict));
const ordinaryFiles = computed(() => props.items.filter((file) => !file.conflict));
const testFiles = computed(() =>
  ordinaryFiles.value.filter((file) => isTestRelatedFile(file.path)));
const testFileCount = computed(() => testFiles.value.length);
const stageableTestFiles = computed(() =>
  testFiles.value.filter((file) => !file.stageBlockedReason));
const canStageTests = computed(() => !props.staged && props.ready && !props.busy && !props.loading
  && !props.pendingPaths.length && stageableTestFiles.value.length > 0);
const itemFilter = computed(() => !props.staged && filters.hideTests
  ? (file: GitFileChange) => !isTestRelatedFile(file.path)
  : undefined);

function changeIndex(file: GitFileChange) {
  if (!props.busy && !props.loading && (props.staged || !file.stageBlockedReason)) {
    emit('changeIndex', { scope: GitIndexScope.file, path: file.path }, action.value);
  }
}

function stageTests() {
  if (canStageTests.value) {
    emit('changeIndex', {
      scope: GitIndexScope.paths,
      paths: stageableTestFiles.value.map((file) => file.path),
    }, GitIndexAction.stage);
  }
}
</script>

<template>
  <section
    class="change-list"
    :aria-label="staged ? t('git.stagedChanges') : t('git.unstagedChanges')"
    :aria-busy="loading"
  >
    <header>
      <span>
        {{ staged ? t('git.staged') : t('git.unstaged') }} <small>{{ items.length }}</small>
      </span>
      <git-test-files-toggle
        v-if="!staged"
        v-model="filters.hideTests"
        :count="testFileCount"
        :stage-count="stageableTestFiles.length"
        :stage-disabled="!canStageTests"
        @stage="stageTests"
      />
    </header>
    <div class="tree-scroll">
      <git-conflict-list
        :items="conflicts"
        :selected-path="selectedPath"
        @select="emit('select', $event)"
      />
      <diff-tree
        :items="ordinaryFiles"
        :item-filter="itemFilter"
        :repo-path="repo.repoPath"
        :state-key="gitChangesTreeStateKey(repo.repoPath, staged)"
        :data-ready="ready"
        reveal-selection
        selection-group=""
        :model-value="selectedPath"
        :disabled-paths="pendingPaths"
        :index-action="action"
        :index-disabled="busy || loading"
        @select="emit('select', $event)"
        @activate="changeIndex"
        @discard-selection="emit('discard', $event)"
        @index-directory="
          emit('changeIndex', { scope: GitIndexScope.directory, path: $event }, action)
        "
        @index-selection="
          emit('changeIndex', { scope: GitIndexScope.paths, paths: $event[0].paths }, action)
        "
      >
        <template #actions="{ item }">
          <button
            class="file-action"
            :aria-label="t(staged ? 'git.unstagePath' : 'git.stagePath', { path: item.path })"
            :title="staged ? t('git.unstage') : item.stageBlockedReason ?? t('git.stage')"
            :disabled="busy || loading || (!staged && !!item.stageBlockedReason)"
            @click="changeIndex(item)"
          >
            {{ staged ? '−' : '+' }}
          </button>
        </template>
      </diff-tree>
      <p
        v-if="itemFilter && ordinaryFiles.length && testFileCount === ordinaryFiles.length"
        class="empty-filter"
        role="status"
      >
        {{ t('git.testFilesHidden') }}
      </p>
    </div>
  </section>
</template>

<style scoped lang="less">
.change-list { display: flex; flex-direction: column; height: 100%; min-height: 0; }
header { display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 2rem;
  flex-shrink: 0;
  padding: .35em .65em;
  font-size: .8125rem;
  background: var(--sidebar);
  border-bottom: 1px solid var(--divider);
  }
small { color: var(--muted); margin-left: .4em; }
.tree-scroll { flex: 1; min-height: 0; overflow: auto; }
.empty-filter { padding: 1em; color: var(--muted); font-size: .8125rem; text-align: center; }
.file-action { flex-shrink: 0;
  width: 1.5em;
  height: 1.6em;
  color: var(--muted);
  font-size: .875rem;
  }
.file-action:hover:not(:disabled) { background: var(--hover); color: var(--text); }
.file-action:disabled { opacity: .4; }
</style>
