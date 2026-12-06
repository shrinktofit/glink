<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { inject } from 'vue';
import { appKey } from './app-context.js';
import WorktreeDeleteDialog from './components/git/worktree-delete-dialog.vue';
import { RouterView, useRoute } from 'vue-router';
import { RouteName } from './router.js';
import GlinkMenu from './components/glink-menu.vue';
import ReviewLauncher from './components/review/review-launcher.vue';
import ReviewPanel from './components/review/review-panel.vue';
import ReviewCommentDialog from './components/review/review-comment-dialog.vue';
import { useReviewStore } from './review/review-store.js';
import { useLocalePreference } from './i18n.ts';
import QuickNavigation from './components/quick-navigation.vue';
import ShellOpenDialog from './components/shell-open-dialog.vue';
import WorktreeOpenButton from './components/worktree-open-button.vue';
import { useShellStore } from './shell/shell-store.ts';

const { t } = useI18n();
useLocalePreference();
const route = useRoute();
const app = inject(appKey)!;
const review = useReviewStore();
const shell = useShellStore();
</script>

<template>
  <v-app>
    <v-main>
      <div
        class="glink-shell"
        :class="{ 'workspace-theme': route.name !== RouteName.worktree }"
      >
        <header class="app-bar workspace-theme">
          <glink-menu />
          <span
            v-if="route.name !== RouteName.starter"
            class="muted"
          >{{
            route.name === RouteName.workspace
              ? route.params.name
              : route.name === RouteName.worktree
                ? t('app.repository')
                : t('app.workspaces')
          }}</span>
          <div class="header-actions">
            <worktree-open-button v-if="route.name === RouteName.worktree" />
            <review-launcher />
          </div>
        </header>
        <div class="app-body">
          <router-view />
          <review-panel v-if="review.activeScope && review.panelOpen" />
        </div>
      </div>
      <review-comment-dialog v-if="review.activeScope && review.current?.composer" />
      <quick-navigation />
      <shell-open-dialog v-if="shell.failedDirectories.length" />
      <worktree-delete-dialog
        v-if="app.deleteWorktreePath.value"
        :key="app.deleteWorktreePath.value"
        :path="app.deleteWorktreePath.value"
        @close="app.deleteWorktreePath.value = undefined"
      />
    </v-main>
  </v-app>
</template>

<style scoped lang="less">
.glink-shell {
  height: 100dvh;
  display: flex;
  flex-direction: column;
  padding: 0.75em;
  gap: 0.75em;
}
.app-bar {
  display: flex;
  gap: 1.3em;
  align-items: center;
  flex-shrink: 0;
  height: 2.7em;
  padding: 0 0.4em;
}
.app-body {
  display: flex;
  gap: 0.8em;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.app-body > :first-child { flex: 1; min-width: 0; }
.header-actions { display: flex; align-items: center; gap: .6em; margin-left: auto; }
</style>
