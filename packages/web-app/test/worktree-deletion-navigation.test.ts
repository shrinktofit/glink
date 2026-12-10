// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { VProgressCircular } from 'vuetify/components/VProgressCircular';
import { VProgressLinear } from 'vuetify/components/VProgressLinear';
import { defineComponent, ref } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GitDiffType,
  PreflightState,
  WorktreePreflightCheck,
  WorktreeDeletionPhase,
  WorktreeDeletionState,
  worktreePreflightChecks,
  type RepositoryOverview,
  type WorktreeDeletionPlan,
  type WorktreeDeletionProgress,
  type WorktreeDeletionReference,
  type WorktreeDeletionResult,
  type WorktreeDeletionTarget,
  type WorktreePreflightProgress,
} from '@glink/protocol/git';
import { appKey } from '../src/app-context.ts';
import RepositoryPage from '../src/components/git/repository-page.vue';
import WorktreeDeleteDialog from '../src/components/git/worktree-delete-dialog.vue';
import { GitService } from '../src/git/git-service.ts';
import { RouteName } from '../src/router.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const mainPath = 'C:/temporary/main';
const linkedPath = 'C:/temporary/linked';
const otherPath = 'C:/temporary/other';
const linkedTarget = {
  path: linkedPath,
  state: WorktreeDeletionState.checkout,
  main: false,
  mainWorktreePath: mainPath,
  survivingRefs: ['refs/heads/main'],
  detached: true,
  changes: false,
};

async function openDeletion(options: {
  currentPath?: string;
  targets?: WorktreeDeletionTarget[];
  references?: WorktreeDeletionReference[];
  reviewDetail?: string;
} = {}) {
  const targets = options.targets ?? [linkedTarget];
  const plan: WorktreeDeletionPlan = {
    token: 'confirmation',
    worktreePath: targets.at(-1)!.path,
    worktrees: targets,
    references: options.references ?? [],
  };
  let deleted: string[] = [];

  function overview(path: string): RepositoryOverview {
    return {
      rootPath: path,
      worktrees: [mainPath, linkedPath, otherPath]
        .filter((entry) => !deleted.includes(entry))
        .map((entry) => ({
          path: entry,
          current: entry === path,
          detached: true,
          bare: false,
          locked: false,
          prunable: false,
        })),
      branches: [],
      tags: [],
      remotes: [],
      stashes: [],
      submodules: [],
    };
  }

  const git = new GitService();
  vi.spyOn(git, 'getWorktreeModification').mockResolvedValue({ modified: false });
  const readOverview = vi.spyOn(git, 'getRepositoryOverview')
    .mockImplementation((path) => Promise.resolve(overview(path)));
  const readStatus = vi.spyOn(git, 'getWorktreeStatus').mockResolvedValue({
    head: 'a'.repeat(40),
    indexFingerprint: 'index',
    staged: [{ path: 'file.txt', type: GitDiffType.modified }],
    unstaged: [],
  });
  vi.spyOn(git, 'getFileDiff').mockResolvedValue({ original: 'before', modified: 'after' });
  const remove = vi.fn((
    _token: string, _onProgress: (progress: WorktreeDeletionProgress) => void,
  ): Promise<WorktreeDeletionResult> => {
    deleted = targets.map((target) => target.path);
    return Promise.resolve({ deleted, remaining: [], recordErrors: [] });
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/',
        name: RouteName.starter,
        component: { template: '<main data-starter />' },
      },
      {
        path: '/workspace',
        name: RouteName.workspaceStarter,
        component: { template: '<main data-workspaces />' },
      },
      {
        path: '/workspace/:name',
        name: RouteName.workspace,
        component: { template: '<main data-workspace />' },
      },
      {
        path: '/worktree/:worktreePath',
        name: RouteName.worktree,
        component: RepositoryPage,
        props: true,
      },
    ],
  });
  const app = {
    router,
    gitService: git,
    deletionVersion: ref(0),
    refreshCatalog: vi.fn().mockResolvedValue(undefined),
    workspaceService: {
      planWorktreeDeletion: vi.fn((
        _path: string, onProgress: (progress: WorktreePreflightProgress) => void,
      ) => {
        for (const { id } of worktreePreflightChecks) {
          onProgress(id === WorktreePreflightCheck.review && options.reviewDetail
            ? { id, state: PreflightState.warn, detail: options.reviewDetail }
            : { id, state: PreflightState.ok });
        }
        return Promise.resolve(plan);
      }),
      deleteWorktree: remove,
    },
  };
  await router.push({
    name: RouteName.worktree,
    params: { worktreePath: options.currentPath ?? linkedPath },
  });
  const wrapper = mount(defineComponent({
    components: { RouterView, WorktreeDeleteDialog },
    setup: () => ({ path: plan.worktreePath }),
    template: '<RouterView /><WorktreeDeleteDialog :path="path" />',
  }), {
    attachTo: document.body,
    global: {
      plugins: [createPinia(), router],
      components: { VProgressCircular, VProgressLinear },
      provide: { [appKey as symbol]: app },
      stubs: { GitHistoryView: true, DiffView: { template: '<div data-reader />' } },
    },
  });
  await flushPromises();

  async function confirm() {
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
  }

  return {
    wrapper,
    router,
    app,
    remove,
    readOverview,
    readStatus,
    overview,
    confirm,
  };
}

describe('Worktree deletion confirmation information', () => {
  it.each([false, true])('omits single-target metadata while retaining warnings; main: %s',
    async (main) => {
      /// @case One worktree has a preflight warning and a workspace project reference.
      /// @expect Show its path once, preserve risk and reference details, and omit type and HEAD.
      const head = 'b'.repeat(40);
      const { wrapper } = await openDeletion({
        targets: [{
          ...linkedTarget,
          main,
          repositoryDataOwner: main ? linkedPath : undefined,
          head,
          changes: true,
        }],
        reviewDetail: 'Uncommitted changes will be deleted.',
        references: [{
          workspaceId: 'workspace',
          workspaceName: 'Workspace',
          projectId: 'project',
          projectName: 'Project',
          worktreePath: linkedPath,
        }],
      });
      const dialog = wrapper.get('dialog');
      expect(dialog.text().split(linkedPath)).toHaveLength(2);
      expect(dialog.text()).not.toContain(head);
      expect(dialog.text()).not.toContain('Linked worktree');
      expect(dialog.text()).not.toContain('Main worktree');
      expect(dialog.text()).toContain('Uncommitted or untracked changes will be deleted.');
      expect(dialog.text()).toContain('Workspace / Project');
      expect(dialog.text()).toContain('This cannot be undone.');
      expect(dialog.text().includes('Local repository data, including local branches'))
        .toBe(main);
    },
  );

  it('lists every deletion target when submodule worktrees are included', async () => {
    /// @case A linked worktree and its submodule are both scheduled for deletion.
    /// @expect Keep the complete ordered scope and repository-data warning without HEAD metadata.
    const childPath = `${linkedPath}/child`;
    const head = 'b'.repeat(40);
    const { wrapper } = await openDeletion({
      targets: [
        {
          ...linkedTarget,
          path: childPath,
          mainWorktreePath: childPath,
          main: true,
          repositoryDataOwner: linkedPath,
          head,
        },
        { ...linkedTarget, head },
      ],
    });
    const dialog = wrapper.get('dialog');
    expect(dialog.findAll('ul[aria-label="Worktrees to delete"] > li')
      .map((item) => item.text())).toEqual([childPath, linkedPath]);
    expect(dialog.text()).not.toContain(head);
    expect(dialog.text()).toContain('Local repository data, including local branches');
  });
});

describe('Worktree deletion execution information', () => {
  it.each([false, true])('shows one current step for a single target; interrupted: %s',
    async (interrupted) => {
      /// @case A single worktree is collecting links, then completes or loses its progress stream.
      /// @expect Show the path, operation and activity icon once; keep the outcome explicit.
      const { wrapper, remove, confirm } = await openDeletion({ currentPath: otherPath });
      const pending = Promise.withResolvers<WorktreeDeletionResult>();
      remove.mockImplementationOnce((_token, onProgress) => {
        onProgress({
          phase: WorktreeDeletionPhase.scan,
          worktreePath: linkedPath,
          completed: 0,
          total: 1,
        });
        return pending.promise;
      });
      try {
        await confirm();
        const dialog = wrapper.get('dialog');
        expect(dialog.text().split(linkedPath)).toHaveLength(2);
        expect(dialog.text().split('Collect symbolic links and junctions')).toHaveLength(2);
        expect(dialog.findAll('.v-progress-circular')).toHaveLength(1);
        expect(dialog.findAll('[role="progressbar"]')).toHaveLength(1);
        expect(dialog.text()).not.toContain('Deleted 0 / 1');
      } finally {
        if (interrupted) {
          pending.reject(new Error('Progress connection lost. Deletion outcome is unknown.'));
        } else {
          pending.resolve({ deleted: [linkedPath], remaining: [], recordErrors: [] });
        }
        await flushPromises();
      }
      const execution = wrapper.get('.execution');
      expect(execution.findAll('.v-progress-circular')).toHaveLength(0);
      if (interrupted) {
        expect(execution.text()).toContain('Collect symbolic links and junctions');
        expect(wrapper.text()).toContain('Deletion outcome is unknown.');
        expect(execution.text()).not.toContain('Deletion complete');
      } else {
        expect(execution.text()).toBe('Deletion complete');
      }
    },
  );

  it('keeps target steps and counts while showing global cleanup only once', async () => {
    /// @case A submodule and its parent are deleted before workspace records are cleaned.
    /// @expect Show one activity icon and operation, retain per-target results and overall counts.
    const childPath = `${linkedPath}/child`;
    const { wrapper, remove, confirm } = await openDeletion({
      currentPath: otherPath,
      targets: [
        {
          ...linkedTarget,
          path: childPath,
          mainWorktreePath: childPath,
          main: true,
        },
        linkedTarget,
      ],
    });
    const pending = Promise.withResolvers<WorktreeDeletionResult>();
    let report!: (progress: WorktreeDeletionProgress) => void;
    remove.mockImplementationOnce((_token, onProgress) => {
      report = onProgress;
      return pending.promise;
    });
    try {
      await confirm();
      report({
        phase: WorktreeDeletionPhase.scan,
        worktreePath: childPath,
        completed: 0,
        total: 2,
      });
      await flushPromises();
      const execution = wrapper.get('.execution');
      expect(execution.text().split('Collect symbolic links and junctions')).toHaveLength(2);
      expect(execution.findAll('.v-progress-circular')).toHaveLength(1);
      expect(execution.text()).toContain('Deleted 0 / 2 worktrees');
      report({
        phase: WorktreeDeletionPhase.deleted,
        worktreePath: childPath,
        completed: 1,
        total: 2,
      });
      report({
        phase: WorktreeDeletionPhase.deleted,
        worktreePath: linkedPath,
        completed: 2,
        total: 2,
      });
      report({ phase: WorktreeDeletionPhase.records, completed: 2, total: 2 });
      await flushPromises();
      expect(execution.text().split('Remove workspace project and dependency records'))
        .toHaveLength(2);
      expect(execution.findAll('.v-progress-circular')).toHaveLength(1);
      expect(execution.text()).toContain('Deleted 2 / 2 worktrees');
    } finally {
      pending.resolve({ deleted: [childPath, linkedPath], remaining: [], recordErrors: [] });
      await flushPromises();
    }
    expect(wrapper.get('.execution').text()).toContain('Deletion complete');
  });
});

describe('Navigation and reading context after worktree deletion', () => {
  it('updates another worktree without resetting the current reader or draft', async () => {
    /// @case Delete linked while reading a staged diff in other; metadata refresh is slow.
    /// @expect Keep the route, mounted reader, scroll and draft;
    /// remove only the deleted sidebar row.
    const {
      wrapper,
      router,
      readOverview,
      readStatus,
      overview,
      confirm,
    } = await openDeletion({ currentPath: otherPath });
    await wrapper.findAll('.views button')[0].trigger('click');
    await wrapper.get('[aria-label="Staged changes"] [role="treeitem"]').trigger('click');
    await flushPromises();
    await wrapper.get('[aria-label="Commit message"]').setValue('Keep my draft');
    const page = wrapper.get('.repository-view').element;
    const reader = wrapper.get<HTMLElement>('[data-reader]').element;
    reader.scrollTop = 73;
    const pending = Promise.withResolvers<RepositoryOverview>();
    readOverview.mockReturnValueOnce(pending.promise);
    try {
      await confirm();
      expect(router.currentRoute.value.params.worktreePath).toBe(otherPath);
      expect(wrapper.get('.repository-view').element).toBe(page);
      expect(wrapper.get('[data-reader]').element).toBe(reader);
      expect(readStatus).toHaveBeenCalledOnce();
    } finally {
      pending.resolve(overview(otherPath));
      await flushPromises();
    }
    expect(wrapper.find(`.nav-entry[title="${linkedPath}"]`).exists()).toBe(false);
    expect(wrapper.get('[data-reader]').element).toBe(reader);
    expect(reader.scrollTop).toBe(73);
    expect(wrapper.get<HTMLInputElement>('[aria-label="Commit message"]').element.value)
      .toBe('Keep my draft');
  });

  it('opens the main worktree after deleting the currently open linked worktree', async () => {
    /// @case The open linked checkout is successfully deleted.
    /// @expect Validate and open its main worktree; never refresh the deleted directory.
    const { router, readStatus, confirm } = await openDeletion();
    await confirm();
    await vi.waitFor(() => {
      expect(router.currentRoute.value.name).toBe(RouteName.worktree);
      expect(router.currentRoute.value.params.worktreePath).toBe(mainPath);
      expect(readStatus.mock.calls.map(([path]) => path)).toEqual([linkedPath, mainPath]);
    });
  });

  it('finishes loading the main worktree when the deletion refresh arrives during its first read',
    async () => {
      /// @case Navigation mounts the main worktree while its first status request is slow.
      /// @expect The deletion refresh cannot leave the new view without its staged files.
      const { wrapper, readStatus, confirm } = await openDeletion();
      const pending = Promise.withResolvers<Awaited<ReturnType<GitService['getWorktreeStatus']>>>();
      readStatus.mockImplementation(() => pending.promise);
      try {
        await confirm();
        await vi.waitFor(() => {
          expect(readStatus.mock.calls.map(([path]) => path)).toContain(mainPath);
        });
      } finally {
        pending.resolve({
          head: 'a'.repeat(40),
          indexFingerprint: 'main-index',
          staged: [{ path: 'main-file.txt', type: GitDiffType.modified }],
          unstaged: [],
        });
        await flushPromises();
      }
      await wrapper.findAll('.views button')[0].trigger('click');
      expect(wrapper.find('[aria-label="Unstage main-file.txt"]').exists()).toBe(true);
    },
  );

  it('returns to Start after deleting the currently open main worktree', async () => {
    /// @case The sole main worktree and its repository are successfully deleted.
    /// @expect Open Start, not the workspace list or the deleted repository.
    const { router, wrapper, confirm } = await openDeletion({
      currentPath: mainPath,
      targets: [{ ...linkedTarget, path: mainPath, main: true }],
    });
    await confirm();
    await vi.waitFor(() => {
      expect(router.currentRoute.value.name).toBe(RouteName.starter);
      expect(wrapper.find('[data-starter]').exists()).toBe(true);
    });
  });

  it.each(['unavailable', 'navigation-aborted', 'navigation-error'])(
    'returns to Start when opening the main worktree fails: %s', async (failure) => {
      /// @case Deletion succeeds, but Git or the router cannot open the main worktree.
      /// @expect Reach Start and retain the successful deletion result without replaying the write.
      const {
        wrapper,
        router,
        readOverview,
        remove,
        confirm,
      } = await openDeletion();
      if (failure === 'unavailable') {
        readOverview.mockRejectedValueOnce(new Error('Main worktree is unavailable.'));
      } else {
        router.onError(vi.fn());
        router.beforeEach((to) => {
          if (to.params.worktreePath === mainPath) {
            if (failure === 'navigation-error') {
              throw new Error('Cannot open repository page.');
            }
            return false;
          }
        });
      }
      await confirm();
      await vi.waitFor(() => {
        expect(router.currentRoute.value.name).toBe(RouteName.starter);
        expect(wrapper.text()).toContain('Deletion complete');
        expect(remove).toHaveBeenCalledOnce();
      });
    },
  );

  it('keeps the surviving current worktree when only a child deletion succeeds', async () => {
    /// @case Child removal succeeds, but its parent remains after a partial deletion failure.
    /// @expect Refresh the parent in place without navigating away or retrying deletion.
    const child = {
      ...linkedTarget,
      path: `${linkedPath}/child`,
      main: true,
      mainWorktreePath: `${linkedPath}/child`,
    };
    const { router, remove, confirm } = await openDeletion({ targets: [child, linkedTarget] });
    remove.mockResolvedValueOnce({
      deleted: [child.path],
      remaining: [linkedPath],
      recordErrors: [],
      failed: { path: linkedPath, error: 'File is busy.' },
    });
    await confirm();
    expect(router.currentRoute.value.params.worktreePath).toBe(linkedPath);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('leaves a workspace route in place after deleting one of its worktrees', async () => {
    /// @case The user is on a workspace page when a referenced worktree is deleted.
    /// @expect Keep the workspace route and publish the normal in-place data refresh.
    const { router, app, confirm } = await openDeletion();
    await router.push({ name: RouteName.workspace, params: { name: 'Workspace' } });
    await confirm();
    expect(router.currentRoute.value.name).toBe(RouteName.workspace);
    expect(app.deletionVersion.value).toBe(1);
    expect(app.refreshCatalog).toHaveBeenCalledOnce();
  });

  it('does not pull the user back after they leave during the main-worktree lookup', async () => {
    /// @case Main-worktree validation is pending when the user navigates to another page.
    /// @expect Complete the refresh without overwriting the user's newer navigation.
    const {
      router,
      wrapper,
      readOverview,
      overview,
    } = await openDeletion();
    const pending = Promise.withResolvers<RepositoryOverview>();
    readOverview.mockReturnValueOnce(pending.promise);
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    await router.push({ name: RouteName.starter });
    pending.resolve(overview(mainPath));
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(RouteName.starter);
  });
});
