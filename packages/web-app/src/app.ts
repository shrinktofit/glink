import { createApp, shallowRef, ref, type App as VueApp } from 'vue';
import { createPinia } from 'pinia';
import type { Router } from 'vue-router';
import type { GlinkCatalog } from '@glink/protocol/workspace';
import { createVuetify } from 'vuetify';
import { createVueI18nAdapter } from 'vuetify/locale/adapters/vue-i18n';
import { useI18n } from 'vue-i18n';
import { createGlinkI18n } from './i18n.ts';
import 'vuetify/styles';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist/wght-italic.css';
import '@fontsource-variable/geist-mono';
import '@fontsource-variable/geist-mono/wght-italic.css';
import GlinkApp from './glink-app.vue';
import { GitService } from './git/git-service.js';
import { GitRepoService, gitRepoServiceKey } from './git/git-repo-service.js';
import './styles.less';
import './workspace/workspace-theme.less';
import './styles/command-menu.less';
import { appKey } from './app-context.js';
import { createGlinkRouter } from './router.js';
import { WorkspaceService } from './workspace/workspace-service.js';
import { useWorkspaceCommitFilterStore } from './ui-state/workspace-commit-filter-store.js';
import { useRecentEntriesStore } from './ui-state/recent-entries-store.js';

export class App {
  static async create() {
    const app = new App(await WorkspaceService.catalog());
    await app.router.isReady();
    app.vueApp.mount('#root');
    return app;
  }

  readonly deleteWorktreePath = ref<string>();
  readonly deletionVersion = ref(0);

  readonly catalog = shallowRef<GlinkCatalog>();
  readonly router: Router;
  readonly workspaceService: WorkspaceService;
  readonly vueApp: VueApp;
  readonly gitService: GitService;
  readonly gitRepoService: GitRepoService;

  async refreshCatalog(signal?: AbortSignal) {
    const catalog = await this.workspaceService.catalog(signal);
    if (!signal?.aborted) {
      this.catalog.value = catalog;
      this._commitFilter.pruneWorkspaces(catalog.workspaces.map((workspace) => workspace.id));
      this._recentEntries.pruneWorkspaces(catalog.workspaces.map((workspace) => workspace.id));
    }
  }

  private constructor(catalog: GlinkCatalog) {
    this.catalog.value = catalog;
    this.workspaceService = new WorkspaceService(catalog.home);
    this.gitService = new GitService();
    this.gitRepoService = new GitRepoService(
      this.gitService,
      'U:\\Repos\\codex-worktrees\\helix-next\\vortex',
    );
    this.router = createGlinkRouter(this.gitRepoService.repoPath);
    this.vueApp = createApp(GlinkApp);
    const pinia = createPinia();
    this.vueApp.use(pinia);
    this._commitFilter = useWorkspaceCommitFilterStore(pinia);
    this._recentEntries = useRecentEntriesStore(pinia);
    this._commitFilter.pruneWorkspaces(catalog.workspaces.map((workspace) => workspace.id));
    this._recentEntries.pruneWorkspaces(catalog.workspaces.map((workspace) => workspace.id));
    const i18n = createGlinkI18n();
    this.vueApp.use(i18n);
    this.vueApp.use(createVuetify({
      theme: { defaultTheme: 'light' },
      locale: { adapter: createVueI18nAdapter({ i18n, useI18n }) },
    }));
    this.vueApp.use(this.router);
    this.vueApp.provide(gitRepoServiceKey, this.gitRepoService);
    this.vueApp.provide(appKey, this);
  }

  private readonly _commitFilter: ReturnType<typeof useWorkspaceCommitFilterStore>;
  private readonly _recentEntries: ReturnType<typeof useRecentEntriesStore>;
}
