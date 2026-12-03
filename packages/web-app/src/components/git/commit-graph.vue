<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, onWatcherCleanup, ref, watch } from 'vue';
import {
  commitGraphLimit,
  GitReplayOperation,
  type GitCommit,
  type GitWorktree,
} from '@glink/protocol/git';
import type { GitReferenceLabel } from './git-navigation.js';
import { gitRepoServiceKey } from '../../git/git-repo-service.js';
import GitCommitContextMenu from './git-commit-context-menu.vue';
import { useCommitSelection } from '../../git/use-commit-selection.ts';

const { t } = useI18n();

const props = withDefaults(defineProps<{
  maxCommits?: number;
  refreshKey?: number;
  references?: GitReferenceLabel[];
  worktrees?: readonly GitWorktree[];
  checkoutDisabled?: boolean;
  head?: string;
  branch?: string;
}>(), {
  maxCommits: commitGraphLimit,
  refreshKey: 0,
  references: () => [],
  worktrees: () => [],
  head: undefined,
  branch: undefined,
});
const selected = defineModel<string[]>({ default: () => [] });
const emit = defineEmits<{
  select: [commit: GitCommit];
  loaded: [commits: GitCommit[]];
  checkout: [sha: string];
  openWorktree: [path: string];
  deleteBranch: [branch: string];
  pushBranch: [branch: string];
  checkoutBranch: [branch: string];
  createBranch: [sha: string];
  replay: [operation: GitReplayOperation, commits: GitCommit[]];
  reset: [sha: string];
  squash: [commits: GitCommit[]];
}>();
const context = ref<{ sha: string; x: number; y: number }>();
const contextBranches = computed(() => props.references
  .filter((reference) => reference.sha === context.value?.sha
    && reference.ref.startsWith('refs/heads/'))
  .map((reference) => reference.ref.slice('refs/heads/'.length))
  .sort((left, right) => left.localeCompare(right)));

function deleteBranch(branch: string) {
  context.value = undefined;
  emit('deleteBranch', branch);
}

function pushBranch(branch: string) {
  context.value = undefined;
  emit('pushBranch', branch);
}

function checkoutBranch(branch: string) {
  context.value = undefined;
  emit('checkoutBranch', branch);
}

function createBranch() {
  const sha = context.value!.sha;
  context.value = undefined;
  emit('createBranch', sha);
}

function reset() {
  const sha = context.value!.sha;
  context.value = undefined;
  emit('reset', sha);
}

function replay(operation: GitReplayOperation) {
  const chosen = commits.value.filter((commit) => selected.value.includes(commit.sha));
  context.value = undefined;
  if (operation === GitReplayOperation.cherryPick) {
    chosen.reverse();
  }
  emit('replay', operation, chosen);
}

function squash() {
  const chosen = commits.value.filter((commit) => selected.value.includes(commit.sha));
  context.value = undefined;
  emit('squash', chosen);
}

function doubleClickReference(reference: GitReferenceLabel, event: MouseEvent) {
  if (!reference.ref.startsWith('refs/heads/')) {
    return;
  }
  const branch = reference.ref.slice('refs/heads/'.length);
  if (props.checkoutDisabled || branch === props.branch
    || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
    return;
  }
  checkoutBranch(branch);
}

function doubleClickCommit(commit: GitCommit, event: MouseEvent) {
  const branches = props.references.filter((reference) =>
    reference.sha === commit.sha && reference.ref.startsWith('refs/heads/'));
  if (branches.length === 1) {
    doubleClickReference(branches[0], event);
  }
}

function openWorktree(path: string) {
  context.value = undefined;
  emit('openWorktree', path);
}

function openContextMenu(event: MouseEvent, commit: GitCommit) {
  selection.openContext(commit.sha);
  context.value = { sha: commit.sha, x: event.clientX, y: event.clientY };
}

function checkoutCommit() {
  const sha = context.value!.sha;
  context.value = undefined;
  emit('checkout', sha);
}

function selectCommit(commit: GitCommit, event: MouseEvent | KeyboardEvent) {
  selection.select(commit.sha, event);
  emit('select', commit);
}

function parsePullRequestReference(subject: string) {
  const match = /\(#([1-9]\d*)\)\s*$/.exec(subject);
  if (!match) {
    return undefined;
  }
  const id = match[1];
  const numberStart = match.index + 1;
  return {
    id,
    prefix: subject.slice(0, numberStart),
    suffix: subject.slice(numberStart + id.length + 1),
  };
}

const repo = inject(gitRepoServiceKey);
if (!repo) {
  throw new Error('GitRepoService must be provided.');
}
const commits = ref<GitCommit[]>([]);
const selection = useCommitSelection(selected, () => commits.value.map((commit) => commit.sha));
const pullRequestLinks = ref<Record<string, string>>({});
const loading = ref(true);
const ready = ref(false);
const errorMessage = ref('');

watch(commits, async (history) => {
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  const ids = [...new Set(history.flatMap((commit) => {
    const reference = parsePullRequestReference(commit.subject);
    return reference ? [reference.id] : [];
  }))];
  if (!ids.length) {
    pullRequestLinks.value = {};
    return;
  }
  try {
    const result = await repo.getPullRequestLinks(ids, controller.signal);
    if (!controller.signal.aborted) {
      pullRequestLinks.value = result.links;
    }
  } catch (cause) {
    if (!controller.signal.aborted) {
      console.error('Could not load pull request links:', cause);
    }
  }
});

const headHistory = computed(() => {
  const bySha = new Map(commits.value.map((commit) => [commit.sha, commit]));
  const history = new Set<string>();
  const pending = props.head ? [props.head] : [];
  // The graph contains the topological prefix of HEAD plus all displayed reference histories.
  // Follow every merge parent, independently of which row is selected or which lane it uses.
  while (pending.length) {
    const sha = pending.pop()!;
    if (history.has(sha)) {
      continue;
    }
    history.add(sha);
    const commit = bySha.get(sha);
    if (commit) {
      pending.push(...commit.parents);
    }
  }
  return history;
});

watch(() => [props.maxCommits, props.refreshKey], async ([maxCommits]) => {
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort());
  loading.value = true;
  context.value = undefined;
  errorMessage.value = '';
  try {
    const result = await repo.getCommitGraph(maxCommits, controller.signal);
    if (!controller.signal.aborted) {
      commits.value = result.commits;
      ready.value = true;
      emit('loaded', result.commits);
    }
  } catch (error: unknown) {
    if (!controller.signal.aborted) {
      errorMessage.value = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (!controller.signal.aborted) {
      loading.value = false;
    }
  }
}, { immediate: true });

const colors = [
  '#e5a100',
  '#a071d3',
  '#2da68b',
  '#e68a34',
  '#df6578',
  '#4a9bc6',
];
const referencesBySha = computed(() => {
  const map = new Map<string, GitReferenceLabel[]>();
  for (const reference of props.references) {
    const group = map.get(reference.sha) ?? [];
    group.push({
      ...reference,
      current: reference.current && reference.ref === `refs/heads/${props.branch}`,
    });
    map.set(reference.sha, group);
  }
  return map;
});
const rowHeight = 1.8;
const graph = computed(() => {
  let lanes: Array<{ sha: string; color: string }> = [];
  let colorIndex = 0;
  let columns = 1;
  const rows = commits.value.map((commit) => {
    const before = [...lanes];
    let lane = lanes.findIndex((entry) => entry.sha === commit.sha);
    if (lane === -1) {
      lane = lanes.length;
      lanes.push({ sha: commit.sha, color: colors[colorIndex++ % colors.length] });
    }
    const color = lanes[lane].color;
    const next = lanes.filter((entry) => entry.sha !== commit.sha);
    commit.parents.forEach((sha, index) => {
      if (!next.some((entry) => entry.sha === sha)) {
        next.splice(Math.min(lane + index, next.length), 0, {
          sha,
          color: index === 0 ? color : colors[colorIndex++ % colors.length],
        });
      }
    });
    const paths: Array<{ d: string; color: string }> = [];
    before.forEach((entry, index) => {
      const x = 1 + index;
      if (entry.sha === commit.sha) {
        paths.push({ d: `M ${x} 0 V ${rowHeight / 2}`, color: entry.color });
      } else {
        const target = next.findIndex((candidate) => candidate.sha === entry.sha);
        const targetX = 1 + target;
        paths.push({
          d: `M ${x} 0 C ${x} ${rowHeight / 2}, ${targetX} ${rowHeight / 2}, ${targetX} ${rowHeight}`,
          color: entry.color,
        });
      }
    });
    commit.parents.forEach((sha) => {
      const target = next.findIndex((entry) => entry.sha === sha);
      const x = 1 + lane;
      const targetX = 1 + target;
      paths.push({
        d: `M ${x} ${rowHeight / 2} C ${x} ${rowHeight * 0.75}, ${targetX} ${rowHeight * 0.75}, ${targetX} ${rowHeight}`,
        color: next[target].color,
      });
    });
    columns = Math.max(columns, lanes.length, next.length);
    lanes = next;
    return {
      commit,
      pullRequest: parsePullRequestReference(commit.subject),
      x: 1 + lane,
      color,
      paths,
    };
  });
  return { rows, width: columns + 1 };
});
</script>

<template>
  <section
    class="commit-graph"
    :aria-busy="loading"
    :aria-label="t('git.commitHistory')"
    :style="{ '--row-height': `${rowHeight}em` }"
  >
    <p
      v-if="loading && !ready"
      class="status"
      role="status"
    >
      {{ t('common.loading') }}
    </p>
    <p
      v-if="errorMessage"
      class="status error"
      role="alert"
    >
      {{ errorMessage }}
    </p>
    <p
      v-if="ready && !commits.length"
      class="status"
    >
      {{ t('git.noCommits') }}
    </p>
    <div
      v-if="ready && commits.length"
      class="history"
    >
      <table :aria-label="t('git.commits')">
        <tbody>
          <tr
            v-for="row in graph.rows"
            :key="row.commit.sha"
            :class="{
              selected: selected.includes(row.commit.sha),
              'current-head': head === row.commit.sha,
              unreachable: !!head && !headHistory.has(row.commit.sha),
            }"
            :aria-selected="selected.includes(row.commit.sha)"
            :aria-current="head === row.commit.sha ? 'true' : undefined"
            tabindex="0"
            @click="selectCommit(row.commit, $event)"
            @dblclick.prevent="doubleClickCommit(row.commit, $event)"
            @contextmenu.prevent="openContextMenu($event, row.commit)"
            @keydown.enter.prevent="selectCommit(row.commit, $event)"
            @keydown.space.prevent="selectCommit(row.commit, $event)"
          >
            <td class="topology">
              <svg
                :width="`${graph.width}em`"
                :height="`${rowHeight}em`"
                :viewBox="`0 0 ${graph.width} ${rowHeight}`"
                aria-hidden="true"
              >
                <path
                  v-for="(path, index) in row.paths"
                  :key="index"
                  :d="path.d"
                  :stroke="path.color"
                  fill="none"
                  stroke-width="0.1"
                />
                <circle
                  :cx="row.x"
                  :cy="rowHeight / 2"
                  r="0.2"
                  :fill="row.color"
                />
              </svg>
            </td>
            <td
              class="subject"
              :title="row.commit.subject"
            >
              <span
                v-if="head === row.commit.sha"
                class="reference head-marker"
                :title="branch ? t('git.checkedOutBranch', { branch }) : t('git.detachedState')"
              >HEAD</span>
              <span
                v-for="reference in referencesBySha.get(row.commit.sha)"
                :key="reference.ref"
                class="reference"
                :class="{ current: reference.current }"
                @dblclick.stop.prevent="doubleClickReference(reference, $event)"
              >{{ reference.current ? '✓ ' : '' }}{{ reference.name }}</span>
              <span class="commit-subject"><template
                v-if="row.pullRequest && pullRequestLinks[row.pullRequest.id]"
              >{{ row.pullRequest.prefix }}<a
                :href="pullRequestLinks[row.pullRequest.id]"
                target="_blank"
                rel="noopener noreferrer"
                @click.stop
                @dblclick.stop
                @contextmenu.stop
                @keydown.enter.stop
                @keydown.space.stop
              >#{{ row.pullRequest.id }}</a>{{ row.pullRequest.suffix }}</template><template
                v-else
              >{{ row.commit.subject }}</template></span>
            </td>
            <td class="author">
              {{ row.commit.author }}
            </td>
            <td class="date">
              <time :datetime="row.commit.authoredAt">
                {{ row.commit.authoredAt.slice(0, 10) }}
              </time>
            </td>
            <td
              class="sha"
              :title="row.commit.sha"
            >
              {{ row.commit.sha.slice(0, 8) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <git-commit-context-menu
      v-if="context"
      :x="context.x"
      :y="context.y"
      :sha="context.sha"
      :checkout-disabled="checkoutDisabled || (!branch && context.sha === head)"
      :branches="contextBranches"
      :worktrees="worktrees"
      :branch-actions-disabled="checkoutDisabled"
      :selected-count="selected.length"
      :current-branch="branch"
      @close="context = undefined"
      @checkout="checkoutCommit"
      @open-worktree="openWorktree"
      @delete-branch="deleteBranch"
      @push-branch="pushBranch"
      @checkout-branch="checkoutBranch"
      @create-branch="createBranch"
      @replay="replay"
      @reset="reset"
      @squash="squash"
    />
  </section>
</template>

<style scoped lang="less">
.commit-graph {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  color: var(--text);
  font-size: 0.875rem;

}

.history {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0 .35em;
}

table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
}

tr:hover { background: var(--hover); }
tr {
  cursor: pointer;
  user-select: none;
}
tr.selected { background: var(--selected); }
tr:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
tr.current-head .commit-subject,
tr.current-head .author,
tr.current-head .date,
tr.current-head .sha { font-weight: 700; }
tr.unreachable .commit-subject,
tr.unreachable .author,
tr.unreachable .date,
tr.unreachable .sha { color: var(--muted); }

.commit-subject a { color: var(--accent); text-decoration: none; }
.commit-subject a:hover { text-decoration: underline; }
.commit-subject a:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }

td {
  height: var(--row-height);
  line-height: var(--row-height);
  padding: 0 .65em;
}

.topology {
  width: 1%;
  padding: 0;

  svg { display: block; }
}

.subject {
  width: 100%;
  max-width: 0;
  min-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reference { display: inline-block;
  color: var(--text);
  font-weight: 400;
  max-width: 22em;
  margin-right: .4em;
  padding: 0 .25em;
  border: 1px solid #e3b841;
  border-radius: .2em;
  font-size: .85em;
  line-height: 1.35;
  vertical-align: middle;
  overflow: hidden;
  text-overflow: ellipsis;
  }
.reference.current { background: #fff5cf; font-weight: 700; }
.head-marker {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
  font-weight: 700;
}
.sha { color: var(--text); font-family: var(--font-mono); }
.status { padding: 1em; color: var(--muted); }
.error { color: var(--error); }
</style>
