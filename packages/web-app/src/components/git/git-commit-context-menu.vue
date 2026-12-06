<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useTemplateRef } from 'vue';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import { GitReplayOperation, type GitWorktree } from '@glink/protocol/git';
import { copyText } from '../../copy-text.js';
import GitBranchMenuItems from './git-branch-menu-items.vue';

const { t } = useI18n();

const props = withDefaults(defineProps<{
  x: number;
  y: number;
  sha: string;
  checkoutDisabled: boolean;
  branches?: readonly string[];
  worktrees: readonly GitWorktree[];
  branchActionsDisabled?: boolean;
  selectedCount?: number;
  currentBranch?: string;
}>(), {
  branches: () => [],
  branchActionsDisabled: false,
  selectedCount: 1,
  currentBranch: undefined,
});
const emit = defineEmits<{
  close: [];
  checkout: [];
  openWorktree: [path: string];
  deleteBranch: [branch: string];
  pushBranch: [branch: string];
  checkoutBranch: [branch: string];
  createBranch: [];
  replay: [operation: GitReplayOperation];
  reset: [];
  squash: [];
}>();
const menu = useTemplateRef<InstanceType<typeof VList>>('menu');

async function copySha() {
  // Start copying during the gesture, while the menu still exists for the DOM copy path.
  const copying = copyText(props.sha, menu.value!.$el as HTMLElement);
  emit('close');
  try {
    await copying;
  } catch { /* Copy failures intentionally remain silent. */ }
}
</script>

<template>
  <v-menu
    :model-value="true"
    :target="[x, y]"
    context-menu
    location="bottom start"
    content-class="command-menu-overlay"
    :transition="false"
    @update:model-value="!$event && emit('close')"
  >
    <v-list
      ref="menu"
      class="commit-menu command-menu"
      role="menu"
      :aria-label="t('git.commitActions')"
    >
      <button
        v-if="selectedCount === 1"
        role="menuitem"
        :disabled="checkoutDisabled"
        @click="!checkoutDisabled && emit('checkout')"
      >
        {{ t('git.checkoutDetached') }}
      </button>
      <button
        v-if="selectedCount === 1"
        role="menuitem"
        :disabled="branchActionsDisabled"
        @click="!branchActionsDisabled && emit('createBranch')"
      >
        {{ t('git.createBranch') }}
      </button>
      <button
        role="menuitem"
        :disabled="branchActionsDisabled"
        @click="!branchActionsDisabled && emit('replay', GitReplayOperation.cherryPick)"
      >
        {{ t('git.cherryPickCommits', { count: selectedCount }, selectedCount) }}
      </button>
      <button
        role="menuitem"
        :disabled="branchActionsDisabled"
        @click="!branchActionsDisabled && emit('replay', GitReplayOperation.revert)"
      >
        {{ t('git.revertCommits', { count: selectedCount }, selectedCount) }}
      </button>
      <button
        v-if="selectedCount > 1"
        role="menuitem"
        :disabled="branchActionsDisabled"
        @click="!branchActionsDisabled && emit('squash')"
      >
        {{ t('squash.menu', { count: selectedCount }) }}
      </button>
      <button
        v-if="selectedCount === 1"
        role="menuitem"
        :disabled="branchActionsDisabled"
        @click="!branchActionsDisabled && emit('reset')"
      >
        {{ t('git.resetHere', { branch: currentBranch ?? 'HEAD' }) }}
      </button>
      <hr role="separator">
      <button
        role="menuitem"
        @click="copySha"
      >
        {{ t('git.copySha') }}
      </button>
      <template v-if="branches.length">
        <hr role="separator">
        <div
          class="menu-heading"
          role="presentation"
        >
          {{ t('git.branch') }}
        </div>
        <v-menu
          v-for="branch in branches"
          :key="branch"
          submenu
          open-on-hover
          :open-on-click="true"
          :open-on-focus="false"
          :disabled="branchActionsDisabled"
          :open-delay="120"
          :transition="false"
          content-class="command-menu-overlay"
        >
          <template #activator="{ props: activatorProps }">
            <button
              v-bind="activatorProps"
              class="branch-action"
              role="menuitem"
              :aria-label="t('git.branchLabel', { branch })"
              :disabled="branchActionsDisabled"
            >
              <span>{{ branch }}</span>
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="m6 4 4 4-4 4"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </button>
          </template>
          <v-list
            class="command-menu"
            role="menu"
            :aria-label="t('git.branchActions', { branch })"
          >
            <git-branch-menu-items
              :branch="branch"
              :worktrees="worktrees"
              :disabled="branchActionsDisabled"
              @open-worktree="emit('openWorktree', $event)"
              @open-editor="emit('close')"
              @delete-branch="emit('deleteBranch', $event)"
              @push-branch="emit('pushBranch', $event)"
              @checkout-branch="emit('checkoutBranch', $event)"
            />
          </v-list>
        </v-menu>
      </template>
    </v-list>
  </v-menu>
</template>

<style scoped lang="less">
.menu-heading { padding: .25em .75em; color: #747b86; font-size: .9em; }
.branch-action { gap: 1em; }
.branch-action span { overflow: hidden; text-overflow: ellipsis; }
.branch-action svg { width: 12px; height: 12px; flex-shrink: 0; margin-left: auto; }
</style>
