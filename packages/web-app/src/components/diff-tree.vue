<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { GitDiffType, GitIndexAction, type GitFileChange } from '@glink/protocol/git';
import { computed, ref, watch } from 'vue';
import FileTree from './file-tree.vue';
import { fileTreePathsOverlap } from './file-tree.js';
import type { FileTreeSelectionEntry } from './file-tree-selection.js';
import type { GitChangeGroup } from '../git/git-change-group.js';
import type { GitIndexBatch } from '../git/git-index-target.js';
import type { GitDiscardTarget } from '../git/git-discard-target.ts';
import { planGitIndexSelection } from '../git/git-index-plan.js';
import GitFileContextMenu from './git/git-file-context-menu.vue';

const { t } = useI18n();
defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  items: readonly GitFileChange[];
  itemFilter?: (item: GitFileChange) => boolean;
  repoPath: string;
  changeGroups?: readonly GitChangeGroup[];
  compactFolders?: boolean;
  disabledPaths?: readonly string[];
  stateKey?: string;
  dataReady?: boolean;
  revealSelection?: boolean;
  multiple?: boolean;
  selectionGroup?: string;
  selectionVisible?: boolean;
  indexAction?: GitIndexAction;
  indexDisabled?: boolean;
}>(), {
  itemFilter: undefined,
  compactFolders: true,
  changeGroups: undefined,
  disabledPaths: () => [],
  stateKey: undefined,
  dataReady: true,
  revealSelection: false,
  multiple: true,
  selectionGroup: undefined,
  selectionVisible: true,
  indexAction: undefined,
  indexDisabled: false,
});
const selected = defineModel<string>();
const emit = defineEmits<{
  select: [item: GitFileChange];
  selectionChange: [paths: readonly string[]];
  activate: [item: GitFileChange];
  indexDirectory: [path: string];
  indexSelection: [batches: readonly GitIndexBatch[]];
  discardSelection: [targets: readonly GitDiscardTarget[]];
}>();
const context = ref<{
  path: string;
  selection: readonly FileTreeSelectionEntry[];
  paths: ReadonlyArray<{ path: string; repoPath: string }>;
  x: number;
  y: number;
}>();
const changeGroups = computed(() => props.changeGroups ?? [{
  id: props.selectionGroup ?? '',
  repoPath: props.repoPath,
  files: props.items,
}]);
watch(() => props.disabledPaths, (paths) => {
  if (context.value && paths.some((path) => fileTreePathsOverlap(path, context.value!.path))) {
    context.value = undefined;
  }
});
watch(() => props.itemFilter, () => {
  context.value = undefined;
});

function canIndexDirectory(path: string) {
  return !!props.indexAction && !props.indexDisabled
    && !props.disabledPaths.some((pending) => fileTreePathsOverlap(path, pending))
    && props.items.some((file) => file.path.startsWith(`${path}/`)
      && (props.indexAction === GitIndexAction.unstage || !file.stageBlockedReason));
}

const indexBatches = computed(() => context.value && props.indexAction
  ? planGitIndexSelection(changeGroups.value, context.value.selection, props.indexAction)
  : []);
const contextIndexDisabled = computed(() => props.indexDisabled || !indexBatches.value.length);
const discardTargets = computed(() => changeGroups.value.flatMap((group) => {
  const selected = context.value?.selection.filter((entry) => entry.group === group.id) ?? [];
  const paths = group.files.filter((file) => selected.some((entry) =>
    file.path === entry.path || file.path.startsWith(`${entry.path}/`)))
    .map((file) => file.path);
  return paths.length ? [{ repoPath: group.repoPath, paths }] : [];
}));
const discardDisabled = computed(() => props.indexDisabled || props.disabledPaths.length > 0
  || !discardTargets.value.length);

function discardSelection() {
  if (props.indexAction !== GitIndexAction.stage || discardDisabled.value) {
    return;
  }
  const targets = discardTargets.value;
  context.value = undefined;
  emit('discardSelection', targets);
}

function indexSelection() {
  if (contextIndexDisabled.value) {
    return;
  }
  const batches = indexBatches.value;
  context.value = undefined;
  emit('indexSelection', batches);
}

function indexDirectory(path: string) {
  if (canIndexDirectory(path)) {
    context.value = undefined;
    emit('indexDirectory', path);
  }
}

function openMenu(
  event: MouseEvent,
  path: string,
  selection: readonly FileTreeSelectionEntry[],
) {
  event.preventDefault();
  event.stopPropagation();
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  context.value = {
    path,
    selection,
    paths: selection.map((entry) => ({
      path: entry.path,
      repoPath: changeGroups.value.find((group) => group.id === entry.group)!.repoPath,
    })),
    x: event.clientX || bounds.left,
    y: event.clientY || bounds.bottom,
  };
}

interface ChangeMarker {
  icon: string;
  label: string;
  color: string;
}

const markers = computed<Record<GitDiffType, ChangeMarker>>(() => ({
  [GitDiffType.added]: { icon: '+', label: t('git.added'), color: 'var(--added)' },
  [GitDiffType.untracked]: { icon: '+', label: t('git.untracked'), color: 'var(--added)' },
  [GitDiffType.deleted]: { icon: '−', label: t('git.deleted'), color: 'var(--deleted)' },
  [GitDiffType.modified]: { icon: 'M', label: t('git.modified'), color: 'var(--modified)' },
  [GitDiffType.renamed]: { icon: 'M', label: t('git.renamed'), color: 'var(--accent)' },
  [GitDiffType.copied]: { icon: '+', label: t('git.copied'), color: 'var(--added)' },
  [GitDiffType.typeChanged]: { icon: 'M', label: t('git.typeChanged'), color: 'var(--modified)' },
  [GitDiffType.unmerged]: { icon: '!', label: t('git.conflict'), color: 'var(--deleted)' },
}));
</script>

<template>
  <file-tree
    v-bind="$attrs"
    v-model="selected"
    :items="items"
    :item-filter="itemFilter"
    :compact-folders="compactFolders"
    :disabled-paths="disabledPaths"
    :state-key="stateKey"
    :data-ready="dataReady"
    :reveal-selection="revealSelection"
    :multiple="multiple"
    :selection-group="selectionGroup"
    :selection-visible="selectionVisible"
    @select="emit('select', $event)"
    @selection-change="emit('selectionChange', $event)"
    @activate="emit('activate', $event)"
    @activate-directory="indexDirectory"
    @contextmenu="(event, item, selection) => openMenu(event, item.path, selection)"
    @directory-contextmenu="openMenu"
  >
    <template #prefix="{ item }">
      <span
        class="diff-marker"
        :style="{ color: markers[item.type].color }"
        :title="markers[item.type].label"
        :aria-label="markers[item.type].label"
      >{{ markers[item.type].icon }}</span>
    </template>
    <template #actions="{ item }">
      <slot
        name="actions"
        :item="item"
      />
    </template>
  </file-tree>
  <git-file-context-menu
    v-if="context"
    :paths="context.paths"
    :x="context.x"
    :y="context.y"
    :index-action="indexAction"
    :index-disabled="contextIndexDisabled"
    :discard-disabled="discardDisabled"
    @index="indexSelection"
    @discard="discardSelection"
    @close="context = undefined"
  />
</template>

<style scoped lang="less">
.diff-marker { width: 12px; flex-shrink: 0; text-align: center; font: 11px var(--font-mono); }
</style>
