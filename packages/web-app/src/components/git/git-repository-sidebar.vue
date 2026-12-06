<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, inject, ref } from 'vue';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import { VProgressCircular } from 'vuetify/components/VProgressCircular';
import type { GitReference, RepositoryOverview } from '@glink/protocol/git';
import { appKey } from '../../app-context.js';
import FileTree from '../file-tree.vue';
import TreeDisclosure from '../tree-disclosure.vue';
import { GitView } from './git-navigation.js';
import GitBranchMenuItems from './git-branch-menu-items.vue';
import type { WorktreeModificationResult } from '../../git/use-worktree-modifications.ts';
import { useExpansionState } from '../../ui-state/use-expansion-state.ts';
import OpenInVisualStudioCodeMenuItem from '../open-in-visual-studio-code-menu-item.vue';

const { t } = useI18n();

const props = defineProps<{
  overview?: RepositoryOverview;
  repoPath: string;
  changeCount: number;
  modifications?: Readonly<Record<string, WorktreeModificationResult>>;
  busy: boolean;
  fetching?: boolean;
  error?: string;
  canGoBack: boolean;
}>();
const app = inject(appKey)!;
enum SidebarMenuKind {
  worktree = 'worktree',
  branch = 'branch',
  remote = 'remote',
  remotes = 'remotes',
}
const context = ref<({ kind: SidebarMenuKind.worktree; path: string }
  | { kind: SidebarMenuKind.branch; branch: string }
  | { kind: SidebarMenuKind.remote; remote: string }
  | { kind: SidebarMenuKind.remotes }) & { x: number; y: number }>();
const view = defineModel<GitView>({ required: true });
const emit = defineEmits<{
  refresh: [];
  openRepository: [path: string];
  selectCommit: [sha: string];
  back: [];
  deleteBranch: [branch: string];
  pushBranch: [branch: string];
  checkoutBranch: [branch: string];
  fetch: [remote?: string];
}>();
const filter = ref('');
const name = computed(() => props.repoPath.split(/[\\/]/).at(-1));
const query = computed(() => filter.value.toLocaleLowerCase());
enum SidebarSection {
  // Reset only this group's previously collapsed default; retain other saved sections.
  worktrees = 'worktrees-v2',
  branches = 'branches',
  remotes = 'remotes',
  tags = 'tags',
  stashes = 'stashes',
  submodules = 'submodules',
}
const { isExpanded, setExpanded } = useExpansionState(
  () => JSON.stringify([
    'repository-sidebar',
    props.repoPath.replaceAll('\\', '/').replace(/\/+$/, ''),
  ]),
  () => [
    ...Object.values(SidebarSection),
    ...(props.overview?.remotes.map((remote) => `remote:${remote.name}`) ?? []),
  ],
  () => props.overview !== undefined,
  (id) => id === SidebarSection.worktrees,
);

function rememberExpansion(id: string, event: Event) {
  setExpanded([id], (event.currentTarget as HTMLDetailsElement).open);
}

const worktrees = computed(() => props.overview?.worktrees.filter((entry) => {
  return `${entry.path} ${entry.branch ?? ''}`.toLocaleLowerCase().includes(query.value);
}).map((worktree) => {
  const status = props.modifications?.[worktree.path];
  const modified = status && 'modified' in status && status.modified;
  let statusText = t('git.readingStatus');
  if (worktree.bare || worktree.prunable) {
    statusText = t('git.statusUnavailable');
  } else if (status && 'error' in status) {
    statusText = `${t('git.statusUnavailable')}: ${status.error}`;
  } else if (status) {
    statusText = modified ? t('git.uncommittedChanges') : t('git.clean');
  }
  return { ...worktree, modified, statusText };
}) ?? []);
const branches = computed(() => props.overview?.branches.filter((entry) => {
  return entry.name.toLocaleLowerCase().includes(query.value);
}).map((entry) => ({ ...entry, path: entry.name })) ?? []);
const remotes = computed(() => props.overview?.remotes.map((remote) => ({
  ...remote,
  items: remote.branches.filter((entry) => entry.name.toLocaleLowerCase().includes(query.value))
    .map((entry) => ({ ...entry, path: entry.name.slice(remote.name.length + 1) })),
})).filter((remote) => {
  return remote.items.length || remote.name.toLocaleLowerCase().includes(query.value);
}) ?? []);
const tags = computed(() => props.overview?.tags.filter((entry) => {
  return entry.name.toLocaleLowerCase().includes(query.value);
}).map((entry) => ({ ...entry, path: entry.name })) ?? []);
const stashes = computed(() => props.overview?.stashes.filter((entry) => {
  return `${entry.name} ${entry.subject}`.toLocaleLowerCase().includes(query.value);
}) ?? []);
const submodules = computed(() => props.overview?.submodules.filter((entry) => {
  return entry.path.toLocaleLowerCase().includes(query.value);
}) ?? []);

function showWorktreeMenu(event: MouseEvent, path: string) {
  context.value = {
    kind: SidebarMenuKind.worktree,
    path,
    x: event.clientX,
    y: event.clientY,
  };
}

function showBranchMenu(event: MouseEvent, branch: GitReference) {
  context.value = {
    kind: SidebarMenuKind.branch,
    branch: branch.name,
    x: event.clientX,
    y: event.clientY,
  };
}

function selectReference(reference: GitReference) {
  emit('selectCommit', reference.sha);
}

function checkoutBranch(branch: GitReference) {
  if (props.busy || props.fetching || branch.current) {
    return;
  }
  context.value = undefined;
  emit('checkoutBranch', branch.name);
}

function showFetchMenu(event: MouseEvent, remote?: string) {
  context.value = remote === undefined
    ? { kind: SidebarMenuKind.remotes, x: event.clientX, y: event.clientY }
    : {
      kind: SidebarMenuKind.remote,
      remote,
      x: event.clientX,
      y: event.clientY,
    };
}

function fetchContext() {
  if (props.busy || props.fetching) {
    return;
  }
  const target = context.value;
  if (target?.kind === SidebarMenuKind.remote) {
    emit('fetch', target.remote);
  } else if (target?.kind === SidebarMenuKind.remotes && props.overview?.remotes.length) {
    emit('fetch');
  }
  context.value = undefined;
}
</script>

<template>
  <aside
    class="repository-sidebar"
    :aria-label="t('git.navigation')"
  >
    <header>
      <button
        v-if="canGoBack"
        class="icon-button"
        :aria-label="t('git.backToRepository')"
        @click="emit('back')"
      >
        ‹
      </button>
      <strong :title="repoPath">{{ name }}</strong>
      <button
        class="icon-button"
        :aria-label="t('git.refreshRepository')"
        :disabled="busy || fetching"
        @click="emit('refresh')"
      >
        ↻
      </button>
    </header>
    <nav class="views">
      <button
        :class="{ active: view === GitView.localChanges }"
        @click="view = GitView.localChanges"
      >
        <span aria-hidden="true">▤</span> {{ t('git.localChanges') }}
        <small>{{ changeCount }}</small>
      </button>
      <button
        :class="{ active: view === GitView.history }"
        @click="view = GitView.history"
      >
        <span aria-hidden="true">☷</span> {{ t('git.allCommits') }}
      </button>
    </nav>
    <input
      v-model="filter"
      class="filter"
      type="search"
      :placeholder="t('git.filter')"
      :aria-label="t('git.filterNavigation')"
    >
    <p
      v-if="error"
      class="error"
      role="alert"
    >
      {{ error }}
    </p>
    <div class="sections">
      <details
        :open="isExpanded(SidebarSection.worktrees)"
        @toggle="rememberExpansion(SidebarSection.worktrees, $event)"
      >
        <summary>
          <tree-disclosure />{{ t('git.worktrees') }} <small>{{ worktrees.length }}</small>
        </summary>
        <button
          v-for="worktree in worktrees"
          :key="worktree.path"
          class="nav-entry"
          :class="{ current: worktree.current }"
          :title="worktree.path"
          :disabled="busy || worktree.prunable || worktree.bare"
          @contextmenu.prevent="showWorktreeMenu($event, worktree.path)"
          @click="emit('openRepository', worktree.path)"
        >
          <span
            class="glyph worktree-glyph"
            :class="{ modified: worktree.modified }"
            role="img"
            :aria-label="worktree.statusText"
            :title="`${worktree.path}\n${worktree.statusText}`"
          >▱</span>
          <span class="entry-name">
            {{ worktree.path.split('/').at(-1) }}
            <span class="secondary">({{ worktree.branch ?? worktree.head?.slice(0, 8) }})</span>
          </span>
          <span
            v-if="worktree.current"
            :aria-label="t('git.currentWorktree')"
          >✓</span>
          <span
            v-else-if="worktree.locked"
            :title="t('git.locked')"
          >⌑</span>
        </button>
      </details>
      <details
        :open="isExpanded(SidebarSection.branches)"
        @toggle="rememberExpansion(SidebarSection.branches, $event)"
      >
        <summary>
          <tree-disclosure />{{ t('git.branches') }} <small>{{ branches.length }}</small>
        </summary>
        <file-tree
          :items="branches"
          :compact-folders="false"
          :multiple="false"
          :aria-label="t('git.branches')"
          @select="selectReference"
          @activate="checkoutBranch"
          @contextmenu="showBranchMenu"
        >
          <template #prefix="{ item }">
            <span
              class="glyph"
              :class="{ current: item.current }"
            >{{ item.current ? '✓' : '⑂' }}</span>
          </template>
        </file-tree>
      </details>
      <details
        :open="isExpanded(SidebarSection.remotes)"
        @toggle="rememberExpansion(SidebarSection.remotes, $event)"
      >
        <summary
          :aria-busy="!!fetching"
          @contextmenu.prevent.stop="showFetchMenu($event)"
        >
          <tree-disclosure />{{ t('git.remotes') }} <small>{{ remotes.length }}</small>
          <v-progress-circular
            v-if="fetching"
            indeterminate
            :size="12"
            :width="1.5"
            :aria-label="t('git.fetching')"
          />
        </summary>
        <details
          v-for="remote in remotes"
          :key="remote.name"
          class="remote"
          :open="isExpanded(`remote:${remote.name}`)"
          @toggle="rememberExpansion(`remote:${remote.name}`, $event)"
        >
          <summary
            :title="remote.fetchUrl"
            @contextmenu.prevent.stop="showFetchMenu($event, remote.name)"
          >
            <tree-disclosure />
            {{ remote.name }}
          </summary>
          <file-tree
            :items="remote.items"
            :compact-folders="false"
            :multiple="false"
            :aria-label="t('git.remoteBranches', { name: remote.name })"
            @select="selectReference"
          >
            <template #prefix>
              <span class="glyph">⑂</span>
            </template>
          </file-tree>
        </details>
      </details>
      <details
        :open="isExpanded(SidebarSection.tags)"
        @toggle="rememberExpansion(SidebarSection.tags, $event)"
      >
        <summary>
          <tree-disclosure />{{ t('git.tags') }} <small>{{ tags.length }}</small>
        </summary>
        <file-tree
          :items="tags"
          :compact-folders="false"
          :multiple="false"
          :aria-label="t('git.tags')"
          @select="selectReference"
        >
          <template #prefix>
            <span class="glyph">◇</span>
          </template>
        </file-tree>
      </details>
      <details
        :open="isExpanded(SidebarSection.stashes)"
        @toggle="rememberExpansion(SidebarSection.stashes, $event)"
      >
        <summary>
          <tree-disclosure />{{ t('git.stashes') }} <small>{{ stashes.length }}</small>
        </summary>
        <button
          v-for="stash in stashes"
          :key="stash.name"
          class="nav-entry"
          :title="`${stash.name}: ${stash.subject}`"
          @click="emit('selectCommit', stash.sha)"
        >
          <span class="glyph">▤</span><span class="entry-name">{{ stash.subject }}</span>
        </button>
      </details>
      <details
        :open="isExpanded(SidebarSection.submodules)"
        @toggle="rememberExpansion(SidebarSection.submodules, $event)"
      >
        <summary>
          <tree-disclosure />{{ t('git.submodules') }} <small>{{ submodules.length }}</small>
        </summary>
        <button
          v-for="submodule in submodules"
          :key="submodule.path"
          class="nav-entry"
          :title="submodule.path"
          :disabled="busy || !submodule.initialized"
          @click="emit('openRepository', `${repoPath}/${submodule.path}`)"
        >
          <span class="glyph">▱</span><span class="entry-name">{{ submodule.path }}</span>
        </button>
      </details>
    </div>
    <v-menu
      v-if="context"
      :model-value="true"
      :target="[context.x, context.y]"
      context-menu
      location="bottom start"
      content-class="command-menu-overlay"
      :transition="false"
      @update:model-value="!$event && (context = undefined)"
    >
      <v-list
        class="command-menu"
        role="menu"
        :aria-label="t('git.navigationActions')"
      >
        <template v-if="context.kind === SidebarMenuKind.worktree">
          <open-in-visual-studio-code-menu-item
            :directories="[context.path]"
            :disabled="busy"
            @invoked="context = undefined"
          />
          <hr role="separator">
          <button
            role="menuitem"
            class="danger"
            :disabled="busy"
            @click="app.deleteWorktreePath.value = context.path; context = undefined"
          >
            {{ t('worktreeDeletion.title') }}
          </button>
        </template>
        <git-branch-menu-items
          v-else-if="context.kind === SidebarMenuKind.branch"
          :branch="context.branch"
          :worktrees="overview?.worktrees ?? []"
          :disabled="busy"
          @open-worktree="emit('openRepository', $event); context = undefined"
          @open-editor="context = undefined"
          @delete-branch="emit('deleteBranch', $event); context = undefined"
          @push-branch="emit('pushBranch', $event); context = undefined"
          @checkout-branch="emit('checkoutBranch', $event); context = undefined"
        />
        <button
          v-else
          role="menuitem"
          :disabled="busy || fetching
            || (context.kind === SidebarMenuKind.remotes && !overview?.remotes.length)"
          @click="fetchContext"
        >
          {{ context.kind === SidebarMenuKind.remote ? t('git.fetch') : t('git.fetchAll') }}
        </button>
      </v-list>
    </v-menu>
  </aside>
</template>

<style scoped lang="less">
.repository-sidebar { display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  background: var(--sidebar);
  font-size: .8125rem;
  }
header { display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 2.2em;
  padding: 0 .7em;
  }
header strong { min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  }
.views { padding: 0 .3em .4em; border-bottom: 1px solid var(--divider); }
.views button { display: flex;
  align-items: center;
  gap: .5em;
  width: 100%;
  min-height: 1.8em;
  padding: 0 .7em;
  border-radius: .2em;
  text-align: left;
  }
.active { background: var(--selected); }
.filter { margin: .5em;
  min-width: 0;
  padding: .3em .5em;
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: .2em;
  font: inherit;
  }
.sections { flex: 1; min-height: 0; overflow: auto; padding: 0 .3em 1em; }
summary {
  display: flex;
  align-items: center;
  gap: .5em;
  cursor: pointer;
  min-height: 1.8em;
  line-height: 1.8em;
  white-space: nowrap;
  list-style: none;
}
summary::-webkit-details-marker { display: none; }
details[open] > summary > .tree-disclosure { --disclosure-rotation: 90deg; }
.sections :deep(.file-tree) { font-size: inherit; padding-left: .5em; }
small { color: var(--muted); font-size: .85em; margin-left: .4em; }
.remote { padding-left: 1em; }
.nav-entry { display: flex;
  align-items: center;
  gap: .5em;
  width: 100%;
  min-height: 1.8em;
  padding: 0 .5em 0 1em;
  text-align: left;
  }
.entry-name { flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  }
.glyph { display: inline-block;
  width: 1em;
  flex-shrink: 0;
  color: var(--muted);
  text-align: center;
  }
.worktree-glyph { position: relative; }
.worktree-glyph.modified::after {
  content: '';
  position: absolute;
  right: -.15em;
  bottom: .1em;
  width: .38em;
  height: .38em;
  border: 1px solid var(--sidebar);
  border-radius: 50%;
  background: #d78a1f;
}
.current { font-weight: 600; }
.secondary { font-weight: 400; }
button:hover:not(:disabled) { background: var(--hover); }
button:disabled { opacity: .45; cursor: default; }
.error { padding: .5em; color: var(--error); overflow-wrap: anywhere; }
</style>
