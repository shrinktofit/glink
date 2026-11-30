<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, onWatcherCleanup, ref, watch } from 'vue';
import type { FileDiffResponse, GitCommitDetail } from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.js';
import DiffTree from '../diff-tree.vue';
import SplitPane from '../split-pane.vue';
import GitCommitInfo from './git-commit-info.vue';
import GitFileDiff from './git-file-diff.vue';
import GitCommitFilesView from './git-commit-files-view.vue';
import { reviewScopeKeySymbol } from '../../review/review-scope.js';
import { useReviewStore } from '../../review/review-store.js';
import {
  ReviewComparison,
  reviewScopeKey,
  type ReviewSource,
} from '../../review/review-types.js';

const { t } = useI18n();

const props = defineProps<{
  sha?: string;
  baseSha?: string;
  projectId?: string;
  projectName?: string;
}>();
const repo = inject(gitRepoServiceKey);
if (!repo) {
  throw new Error('GitRepoService must be provided.');
}
const detail = ref<GitCommitDetail>();
const selectedPath = ref<string>();
const diff = ref<FileDiffResponse>();
const detailError = ref('');
const diffError = ref('');
const columns = ref(0.27);
enum DetailTab {
  commit = 'commit',
  changes = 'changes',
  files = 'files',
}
const tab = ref(DetailTab.changes);
const scope = inject(reviewScopeKeySymbol, undefined);
const review = scope ? useReviewStore() : undefined;
const reviewSource = computed<ReviewSource | undefined>(() => detail.value && selectedPath.value
  ? {
    worktreePath: repo.repoPath,
    projectId: props.projectId,
    projectName: props.projectName ?? repo.repoPath.replaceAll('\\', '/').split('/').at(-1)!,
    path: selectedPath.value,
    comparison: ReviewComparison.commit,
    commit: detail.value.sha,
    baseCommit: props.baseSha,
  }
  : undefined);

watch([detail, () => review?.focusRequest], ([commit, request]) => {
  const source = request?.quote.source;
  if (commit && source && scope && request.scopeKey === reviewScopeKey(scope.value)
    && source.comparison === ReviewComparison.commit && source.commit === commit.sha
    && source.baseCommit === props.baseSha
    && source.worktreePath === repo.repoPath) {
    selectedPath.value = source.path;
    tab.value = DetailTab.changes;
  }
});

watch([() => props.sha, () => props.baseSha], async ([sha, baseSha]) => {
  detail.value = undefined;
  detailError.value = '';
  selectedPath.value = undefined;
  if (baseSha) {
    tab.value = DetailTab.changes;
  }
  if (!sha) {
    return;
  }
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  try {
    const result = await repo.getCommitDetail(sha, controller.signal, baseSha);
    if (!controller.signal.aborted) {
      detail.value = result;
      const request = review?.focusRequest;
      const source = request?.quote.source;
      selectedPath.value = source && scope && request.scopeKey === reviewScopeKey(scope.value)
        && source.worktreePath === repo.repoPath && source.commit === sha
        && source.baseCommit === baseSha
        ? source.path
        : result.files[0]?.path;
    }
  } catch (error: unknown) {
    if (!controller.signal.aborted) {
      detailError.value = error instanceof Error ? error.message : String(error);
    }
  }
}, { immediate: true });

watch([detail, selectedPath, () => props.baseSha], async ([commit, path, baseSha]) => {
  diff.value = undefined;
  diffError.value = '';
  if (!commit || !path) {
    return;
  }
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  try {
    const result = await repo.getCommitDiff(commit.sha, path, controller.signal, baseSha);
    if (!controller.signal.aborted) {
      diff.value = result;
    }
  } catch (error: unknown) {
    if (!controller.signal.aborted) {
      diffError.value = error instanceof Error ? error.message : String(error);
    }
  }
});
</script>

<template>
  <section
    class="commit-detail"
    :aria-label="t('git.commitDetail')"
  >
    <v-tabs
      v-model="tab"
      height="30"
      class="detail-tabs"
    >
      <v-tab :value="DetailTab.commit">
        {{ t('git.commit') }}
      </v-tab>
      <v-tab :value="DetailTab.changes">
        {{ t('git.changes') }}
      </v-tab>
      <v-tab :value="DetailTab.files">
        {{ t('git.files') }}
      </v-tab>
    </v-tabs>
    <p
      v-if="detailError"
      class="status error"
      role="alert"
    >
      {{ detailError }}
    </p>
    <template v-else-if="detail">
      <git-commit-info
        v-if="tab === DetailTab.commit"
        :commit="detail"
      />
      <template v-else>
        <div
          v-if="baseSha && tab === DetailTab.changes"
          class="comparison-info"
          :aria-label="t('git.comparingCommits')"
        >
          <code :title="baseSha">{{ baseSha.slice(0, 8) }}</code>
          <span aria-hidden="true">→</span>
          <code :title="detail.sha">{{ detail.sha.slice(0, 8) }}</code>
        </div>
        <git-commit-info
          v-else
          :commit="detail"
          compact
        />
        <git-commit-files-view
          v-if="tab === DetailTab.files"
          :sha="detail.sha"
        />
        <split-pane
          v-else
          v-model="columns"
          class="commit-changes"
        >
          <template #first>
            <div class="commit-files">
              <diff-tree
                v-model="selectedPath"
                :items="detail.files"
                :repo-path="repo.repoPath"
                :aria-label="t('git.commitFiles')"
              />
              <p
                v-if="!detail.files.length"
                class="status"
              >
                {{ t('git.noFileChanges') }}
              </p>
            </div>
          </template>
          <template #second>
            <git-file-diff
              :path="selectedPath"
              :diff="diff"
              :review-source="reviewSource"
              :error="diffError"
              @close="selectedPath = undefined"
            />
          </template>
        </split-pane>
      </template>
    </template>
    <p
      v-else-if="sha"
      class="status"
      role="status"
    >
      {{ t('common.loading') }}
    </p>
  </section>
</template>

<style scoped lang="less">
.commit-detail { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.detail-tabs { flex-shrink: 0; border-bottom: 1px solid var(--divider); }
.comparison-info {
  display: flex;
  align-items: center;
  gap: .6em;
  min-height: 2em;
  padding: 0 .7em;
  flex-shrink: 0;
  border-bottom: 1px solid var(--divider);
  color: var(--muted);
  font-size: .8125rem;
}
.commit-changes { flex: 1; min-height: 0; }
.commit-files { height: 100%; min-height: 0; overflow: auto; }
.status { padding: 1em; color: var(--muted); font-size: .8125rem; }
.error { color: var(--error); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
