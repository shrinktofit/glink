// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VProgressCircular } from 'vuetify/components/VProgressCircular';
import { VProgressLinear } from 'vuetify/components/VProgressLinear';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WorktreeDeletionPhase,
  WorktreeDeletionState,
  CommitMergeStatus,
  type CommitMergeResult,
  type WorkspaceWorktreeDeletionCandidate,
  type WorktreeDeletionProgress,
  type WorktreeDeletionResult,
} from '@glink/protocol/git';
import WorktreeDeleteDialog from '../src/components/git/worktree-delete-dialog.vue';
import WorkspaceOutline from '../src/components/workspace/workspace-outline.vue';
import { GitRevisionKind } from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import { appKey } from '../src/app-context.ts';
import { RouteName } from '../src/router.ts';
import { WorkspaceService } from '../src/workspace/workspace-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());

function candidate(name: string): WorkspaceWorktreeDeletionCandidate {
  const path = `C:/temporary/${name}`;
  return {
    path,
    projectNames: [name],
    worktrees: [{
      path,
      state: WorktreeDeletionState.checkout,
      main: false,
      mainWorktreePath: 'C:/temporary/main',
      survivingRefs: ['refs/heads/main'],
      head: 'a'.repeat(40),
      detached: true,
      changes: false,
    }],
    references: [{
      workspaceId: 'workspace',
      workspaceName: 'Workspace',
      projectId: name,
      projectName: name,
      worktreePath: path,
    }],
  };
}

async function openDialog(
  candidates = [candidate('safe')], check?: WorkspaceService['checkWorktreeMerge'],
  projectIds?: readonly string[],
) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace/:name', name: RouteName.workspace, component: { template: '<main />' } },
      { path: '/workspaces',
        name: RouteName.workspaceStarter,
        component: { template: '<main />' } },
    ],
  });
  await router.push({ name: RouteName.workspace, params: { name: 'Workspace' } });
  let plannedPaths: string[] = [];
  const service = {
    checkWorktreeMerge: vi.fn().mockImplementation(check ?? ((_token, path) => {
      const target = candidates.flatMap((entry) => entry.worktrees)
        .find((target) => target.path === path)!;
      return Promise.resolve({
        status: target.survivingRefs.length
          ? CommitMergeStatus.confirmed
          : CommitMergeStatus.unconfirmed,
        head: target.head!,
        total: 1,
        uncovered: target.survivingRefs.length ? 0 : 1,
        pullRequests: [],
        containingRefs: target.survivingRefs,
        baseline: { ref: 'refs/heads/main',
          commit: 'a'.repeat(40),
          merged: target.survivingRefs.includes('refs/heads/main') },
      } satisfies CommitMergeResult);
    })),
    inspectWorkspaceWorktreeDeletion: vi.fn()
      .mockResolvedValue({ token: 'inspection', candidates }),
    planWorkspaceWorktreeDeletion: vi.fn().mockImplementation((_id, _token, paths: string[]) => {
      const selected = candidates.filter((candidate) => paths.includes(candidate.path));
      plannedPaths = selected.flatMap((candidate) =>
        candidate.worktrees.map((target) => target.path));
      return Promise.resolve({
        token: 'execute',
        worktreePath: paths[0],
        worktrees: selected.flatMap((candidate) => candidate.worktrees),
        references: selected.flatMap((candidate) => candidate.references),
      });
    }),
    deleteWorktree: vi.fn().mockImplementation(() => Promise.resolve({
      deleted: [...plannedPaths],
      remaining: [],
      recordErrors: [],
    })),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  const app = {
    router,
    workspaceService: service,
    deletionVersion: ref(0),
    refreshCatalog: vi.fn().mockResolvedValue(undefined),
  };
  const wrapper = mount(WorktreeDeleteDialog, {
    attachTo: document.body,
    props: { workspace: { id: 'workspace', name: 'Workspace' }, projectIds },
    global: { plugins: [createPinia(), router],
      components: { VProgressCircular, VProgressLinear },
      provide: { [appKey as symbol]: app } },
  });
  await flushPromises();
  return {
    wrapper,
    service,
    app,
    router,
  };
}

describe('Workspace worktree deletion selection and completion', () => {
  it.each([WorktreeDeletionState.uninitializedSubmodule, WorktreeDeletionState.residue])(
    'explains %s without querying a missing Git checkout', async (state) => {
      /// @case A deletion candidate is an inactive submodule or a main-worktree residue.
      /// @expect Keep it selectable, explain its actual state and never query merge metadata
      /// from the missing checkout or repeat a warning about an already deleted database.
      const entry = candidate('remaining');
      entry.worktrees[0].state = state;
      if (state === WorktreeDeletionState.residue) {
        entry.worktrees[0].main = true;
        entry.worktrees[0].repositoryDataOwner = entry.path;
      } else {
        entry.worktrees[0].head = undefined;
      }
      const { wrapper, service } = await openDialog([entry]);
      expect(service.checkWorktreeMerge).not.toHaveBeenCalled();
      expect(wrapper.get<HTMLInputElement>('.workspace-targets input').element.checked).toBe(true);
      expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(false);
      const status = wrapper.get('[data-worktree-status]');
      expect(status.classes()).toContain(state === WorktreeDeletionState.residue ? 'note' : 'ok');
      await status.trigger('click');
      await vi.waitFor(() => expect(wrapper.find('.worktree-inspection').exists()).toBe(true));
      expect(wrapper.get('.worktree-inspection').text()).toContain(
        state === WorktreeDeletionState.residue
          ? 'empty directory and project records await cleanup'
          : 'Submodule is not initialized',
      );
      expect(wrapper.get('.worktree-inspection').text()).not.toContain('Main worktree');
    },
  );

  it('does not turn an empty selected scope into deletion checks for the entire workspace', () => {
    /// @case All scoped projects have already been removed, leaving an explicit empty selection.
    /// @expect Refuse the request without fetching the full workspace deletion scope.
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const service = new WorkspaceService('C:/temporary/home');
      expect(() => service.inspectWorkspaceWorktreeDeletion('workspace', undefined, []))
        .toThrow('请选择');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it.each(['alpha', 'gamma'])('deletes the selected group or the unselected context target: %s',
    async (contextId) => {
      /// @case Alpha and beta are selected; open the menu on alpha or unselected gamma.
      /// @expect Use the selected group only for alpha, with the shared scoped checks and tree UI.
      const entries = ['alpha', 'beta', 'gamma'].map(candidate);
      const workspace: WorkspaceDocument = {
        version: 3,
        id: 'workspace',
        name: 'Workspace',
        createdAt: '',
        updatedAt: '',
        projects: entries.map((entry) => ({
          id: entry.projectNames[0],
          name: entry.projectNames[0],
          worktreePath: entry.path,
          enabled: true,
          settled: false,
          binding: { kind: GitRevisionKind.branch, revision: 'refs/heads/main' },
        })),
        connections: [],
      };
      const expected = contextId === 'alpha' ? ['alpha', 'beta'] : ['gamma'];
      const service = {
        inspectWorkspaceWorktreeDeletion: vi.fn((
          _id: string, _signal?: AbortSignal, ids?: readonly string[],
        ) => Promise.resolve({ token: 'scoped',
          candidates: entries.filter((entry) =>
            !ids || ids.includes(entry.projectNames[0])) })),
        checkWorktreeMerge: vi.fn((_token: string, _path: string) => Promise.resolve({
          status: CommitMergeStatus.confirmed,
          head: 'a'.repeat(40),
          total: 0,
          uncovered: 0,
          pullRequests: [],
          baseline: { ref: 'refs/heads/main', commit: 'a'.repeat(40), merged: true },
        })),
      };
      const router = createRouter({ history: createMemoryHistory(),
        routes: [
          { path: '/workspace/:name',
            name: RouteName.workspace,
            component: { template: '<main />' } },
          { path: '/worktree/:worktreePath',
            name: RouteName.worktree,
            component: { template: '<main />' } },
        ] });
      await router.push({ name: RouteName.workspace, params: { name: 'Workspace' } });
      const wrapper = mount(WorkspaceOutline, {
        attachTo: document.body,
        props: {
          workspace,
          selected: ['alpha', 'beta'],
          statuses: [],
          busy: false,
          service: service as unknown as WorkspaceService,
        },
        global: { plugins: [createPinia(), router],
          components: { VProgressCircular, VProgressLinear },
          provide: { [appKey as symbol]: {
            router,
            workspaceService: service,
            deleteWorktreePath: ref<string>(),
          } } },
      });
      const row = wrapper.findAll('.project-row').find((row) => row.text().includes(contextId))!;
      await row.trigger('contextmenu');
      const action = wrapper.get('button.danger');
      expect(action.text()).toBe(contextId === 'alpha'
        ? 'Delete worktrees (2)…'
        : 'Delete worktrees…');
      await action.trigger('click');
      await flushPromises();
      expect(service.inspectWorkspaceWorktreeDeletion).toHaveBeenCalledWith(
        workspace.id, expect.any(AbortSignal), expected,
      );
      expect(wrapper.findAll('.workspace-targets .target-name').map((name) => name.text()))
        .toEqual(expected);
      expect(wrapper.find('[data-remove-workspace]').exists()).toBe(false);
      expect(wrapper.findAll('[data-worktree-status]')).toHaveLength(expected.length);
      expect(service.checkWorktreeMerge).toHaveBeenCalledTimes(expected.length);
    },
  );

  it('shows a non-blocking note when another branch contains HEAD but the baseline does not',
    async () => {
      /// @case A checkout is retained by topic while its main baseline does not contain HEAD.
      /// @expect Show the note bubble and both reference names, keeping the checkout selected.
      const entry = candidate('topic');
      entry.worktrees[0].survivingRefs = ['refs/heads/topic'];
      const { wrapper } = await openDialog([entry]);
      const status = wrapper.get('[data-worktree-status]');
      expect(status.classes()).toContain('note');
      expect(wrapper.get<HTMLInputElement>('.workspace-targets input').element.checked).toBe(true);
      expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(false);
      await status.trigger('click');
      await vi.waitFor(() => expect(document.body.textContent).toContain('Contained in topic'));
      expect(document.body.textContent).toContain('baseline main is unconfirmed');
      expect(wrapper.find('.inspection-value.note circle').exists()).toBe(true);
    },
  );

  it.each([false, true])('keeps local baseline confirmation healthy while enriching PR: fail %s',
    async (fail) => {
      /// @case Git confirms baseline integration before a slow optional PR lookup finishes.
      /// @expect Show healthy immediately, then append the PR or keep healthy if lookup fails.
      const local: CommitMergeResult = {
        status: CommitMergeStatus.confirmed,
        head: 'a'.repeat(40),
        total: 0,
        uncovered: 0,
        containingRefs: ['refs/heads/main'],
        pullRequests: [],
        baseline: { ref: 'refs/heads/main', commit: 'a'.repeat(40), merged: true },
      };
      const pending = Promise.withResolvers<CommitMergeResult>();
      const { wrapper } = await openDialog([candidate('safe')],
        async (_token, _path, _options, _signal, onUpdate) => {
          onUpdate!(local);
          return pending.promise;
        });
      const status = wrapper.get('[data-worktree-status]');
      expect(status.classes()).toContain('ok');
      expect(status.attributes('aria-busy')).toBe('true');
      expect(wrapper.get('[role="status"]').text()).toContain('Checking PRs');
      await status.trigger('click');
      await vi.waitFor(() => expect(wrapper.text()).toContain('Merged into baseline main'));
      if (fail) {
        pending.reject(new Error('PR lookup unavailable'));
      } else {
        pending.resolve({ ...local,
          pullRequests: [{
            id: '7',
            url: 'https://forge.invalid/owner/repo/pulls/7',
            mergeCommit: 'b'.repeat(40),
            baseBranch: 'main',
            retainingRefs: ['refs/heads/main'],
          }] });
      }
      await flushPromises();
      expect(status.classes()).toContain('ok');
      expect(status.attributes('aria-busy')).toBe('false');
      expect(wrapper.find('[role="status"]').exists()).toBe(false);
      if (!fail) {
        const link = wrapper.get('.commit-status a');
        expect(link.text()).toBe('(#7)');
        expect(link.attributes('href')).toBe('https://forge.invalid/owner/repo/pulls/7');
      }
    },
  );

  it.each([false, true])('shows a pending PR query after local retention: dirty %s',
    async (dirty) => {
      /// @case Git confirms a topic ref contains HEAD while the baseline PR query is pending.
      /// @expect Keep query progress visible even beside a warning.
      /// Show unconfirmed only on completion.
      const entry = candidate('topic');
      entry.worktrees[0].changes = dirty;
      entry.worktrees[0].survivingRefs = ['refs/heads/topic'];
      const local: CommitMergeResult = {
        status: CommitMergeStatus.confirmed,
        head: 'a'.repeat(40),
        total: 0,
        uncovered: 0,
        pullRequests: [],
        containingRefs: ['refs/heads/topic'],
        baseline: { ref: 'refs/heads/main', commit: 'b'.repeat(40), merged: false },
      };
      const pending = Promise.withResolvers<CommitMergeResult>();
      const { wrapper } = await openDialog([entry],
        async (_token, _path, _options, _signal, onUpdate) => {
          onUpdate!(local);
          return pending.promise;
        });
      const status = wrapper.get('[data-worktree-status]');
      expect(status.attributes('aria-busy')).toBe('true');
      expect(wrapper.get('.workspace-targets [role="status"]').text()).toContain('Checking PRs');
      if (dirty) {
        expect(status.classes()).toContain('warn');
      }
      await status.trigger('click');
      await vi.waitFor(() => expect(wrapper.find('.worktree-inspection').exists()).toBe(true));
      expect(wrapper.get('.commit-status').text()).toContain('Checking merge records');
      expect(wrapper.get('.commit-status').text()).not.toContain('unconfirmed');
      expect(wrapper.find('.merge-actions').exists()).toBe(false);

      pending.resolve(local);
      await flushPromises();
      expect(status.attributes('aria-busy')).toBe('false');
      expect(status.classes()).toContain(dirty ? 'warn' : 'note');
      expect(wrapper.find('.workspace-targets [role="status"]').exists()).toBe(false);
      expect(wrapper.get('.commit-status').text()).toContain('baseline main is unconfirmed');
      expect(wrapper.find('.merge-actions').exists()).toBe(true);
    },
  );

  it('puts the workspace in the title and checks the live baseline despite existing references',
    async () => {
      /// @case A clean checkout is already retained by main.
      /// @expect Show its project name, keep the path on hover and request baseline integration.
      const { wrapper, service } = await openDialog();
      expect(wrapper.get('h2').text()).toBe('Delete worktrees “Workspace”');
      const row = wrapper.get('.workspace-targets > li');
      expect(row.find('.path').exists()).toBe(false);
      await row.get('[data-worktree-status]').trigger('click');
      await vi.waitFor(() => expect(wrapper.text()).toContain('Merged into baseline main'));
      expect(service.checkWorktreeMerge).toHaveBeenCalledOnce();
    },
  );

  it('skips the main-worktree warning for Git submodules and shows severity for each check',
    async () => {
      /// @case A Git submodule is deleted together with its owning linked worktree.
      /// @expect Check commits independently, omit the main-worktree row and show per-row icons.
      const parent = candidate('parent');
      const child = candidate('parent/child');
      child.worktrees[0].main = true;
      child.worktrees[0].submoduleParent = parent.path;
      child.worktrees[0].repositoryDataOwner = parent.path;
      child.worktrees[0].survivingRefs = [];
      const { wrapper, service } = await openDialog([parent, child]);
      service.checkWorktreeMerge.mockResolvedValue({
        status: CommitMergeStatus.confirmed,
        head: 'a'.repeat(40),
        total: 0,
        uncovered: 0,
        pullRequests: [],
        containingRefs: ['refs/heads/main'],
        baseline: { ref: 'refs/heads/main', commit: 'a'.repeat(40), merged: true },
      });
      expect(service.checkWorktreeMerge).toHaveBeenCalledTimes(2);
      const checks = wrapper.findAll<HTMLInputElement>('.workspace-targets input');
      const childStatus = wrapper.findAll('[data-worktree-status]')[1];
      expect(childStatus.classes()).toContain('warn');
      await childStatus.trigger('click');
      await vi.waitFor(() => expect(wrapper.find('.worktree-inspection').exists()).toBe(true));
      expect(wrapper.get('.worktree-inspection').text()).not.toContain('Main worktree');
      await wrapper.get('.merge-actions button').trigger('click');
      await flushPromises();
      expect(childStatus.classes()).toContain('ok');
      expect(wrapper.findAll('.inspection-value .preflight-state-icon')).toHaveLength(3);
      await vi.waitFor(() => expect(wrapper.findAll('.inspection-value')
        .map((row) => row.classes())).toEqual([
        ['inspection-value', 'ok'],
        ['inspection-value', 'ok'],
        ['inspection-value', 'ok'],
      ]));
      await checks[0].setValue(false);
      await flushPromises();
      await checks[0].setValue(true);
      await flushPromises();
      expect(childStatus.classes()).toContain('ok');
    },
  );

  it('keeps the main-worktree warning for an independent repository inside another project',
    async () => {
      /// @case A nested repository is a main worktree, but Git does not identify it as a submodule.
      /// @expect Directory nesting alone cannot suppress its main-worktree risk or severity icon.
      const parent = candidate('parent');
      const child = candidate('parent/independent');
      child.worktrees[0].main = true;
      child.worktrees[0].repositoryDataOwner = child.path;
      const { wrapper, service } = await openDialog([parent, child]);
      const childStatus = wrapper.findAll('[data-worktree-status]')[1];
      expect(childStatus.classes()).toContain('warn');
      await childStatus.trigger('click');
      await vi.waitFor(() => expect(document.body.textContent).toContain('Main worktree'));
      expect(wrapper.findAll('.inspection-value.warn .preflight-state-icon')).toHaveLength(1);
      expect(service.checkWorktreeMerge).toHaveBeenCalledTimes(2);
    },
  );

  it('shows every submodule as a tree node and blocks inherited workspace-reference errors',
    async () => {
      /// @case A linked checkout has two submodules; one is dirty and shared by another workspace.
      /// @expect Keep nodes visible, lock inherited checkboxes and block deletion on child errors.
      const helix = candidate('helix');
      const engine = candidate('helix/vendor/cocos-engine');
      const external = candidate('helix/vendor/cocos-engine/native/external');
      engine.projectNames = ['cocos-engine'];
      external.projectNames = ['external'];
      engine.references[0].projectName = 'cocos-engine';
      external.references[0].projectName = 'external';
      engine.worktrees[0].main = true;
      external.worktrees[0].main = true;
      external.worktrees[0].changes = true;
      external.references.push({ ...external.references[0],
        workspaceId: 'other',
        workspaceName: 'Other workspace' });
      const { wrapper, service } = await openDialog([helix, engine, external]);
      const checks = wrapper.findAll<HTMLInputElement>('.workspace-targets input[type="checkbox"]');
      expect(checks).toHaveLength(3);
      expect(checks.map((check) => check.element.checked)).toEqual([true, true, true]);
      expect(checks.map((check) => check.element.disabled)).toEqual([false, true, true]);
      expect(wrapper.findAll('.workspace-targets strong').map((name) => name.text()))
        .toEqual(['helix', 'cocos-engine', 'external']);
      expect(wrapper.get('button.destructive').text()).toBe('Delete (3)');
      expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
      await wrapper.get('button.destructive').trigger('click');
      await flushPromises();
      expect(service.planWorkspaceWorktreeDeletion).not.toHaveBeenCalled();
    },
  );

  it('preselects parents independently and restores child choices when their parent is unchecked',
    async () => {
      /// @case A parent contains a clean independent worktree and a dirty independent worktree.
      /// @expect Select the healthy parent, inherit descendants and preserve independent choices.
      const candidates = ['parent', 'parent/safe', 'parent/dirty'].map(candidate);
      candidates[2].worktrees[0].changes = true;
      const { wrapper, service } = await openDialog(candidates);
      const checks = wrapper.findAll<HTMLInputElement>('.workspace-targets input[type="checkbox"]');
      expect(checks.map((check) => check.element.checked)).toEqual([true, true, true]);
      expect(checks.map((check) => check.element.disabled)).toEqual([false, true, true]);
      await checks[0].setValue(false);
      expect(checks.map((check) => check.element.checked)).toEqual([false, true, false]);
      expect(checks.map((check) => check.element.disabled)).toEqual([false, false, false]);
      await wrapper.get('button.destructive').trigger('click');
      await flushPromises();
      expect(service.planWorkspaceWorktreeDeletion).toHaveBeenCalledWith(
        'workspace', 'inspection', [candidates[1].path],
      );
    },
  );

  it('selects safe checkouts and explains unchecked or unavailable candidates', async () => {
    /// @case Candidates include clean, dirty, main, shared, unreferenced and unavailable worktrees.
    /// @expect Preselect only the safe one; warnings remain selectable and unavailable rows do not.
    const candidates = [
      'safe',
      'dirty',
      'main',
      'shared',
      'unreferenced',
      'locked',
    ].map(candidate);
    candidates[1].worktrees[0].changes = true;
    candidates[2].worktrees[0].main = true;
    candidates[3].references.push({ ...candidates[3].references[0],
      workspaceId: 'other',
      workspaceName: 'Other workspace' });
    candidates[4].worktrees[0].survivingRefs = [];
    candidates[5].error = 'Worktree is locked';
    const { wrapper, service } = await openDialog(candidates);
    const checks = wrapper.findAll<HTMLInputElement>('.workspace-targets input[type="checkbox"]');
    expect(checks.map((check) => [check.element.checked, check.element.disabled])).toEqual([
      [true, false],
      [false, false],
      [false, false],
      [false, true],
      [false, false],
      [false, true],
    ]);
    await wrapper.findAll('[data-worktree-status]')[3].trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Other workspace'));
    await wrapper.findAll('[data-worktree-status]')[5].trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Worktree is locked'));
    expect(wrapper.get<HTMLInputElement>('[data-remove-workspace]').element.checked).toBe(false);
    expect(wrapper.get<HTMLInputElement>('[data-remove-workspace]').element.disabled).toBe(true);
    await checks[1].setValue(true);
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(service.planWorkspaceWorktreeDeletion).toHaveBeenCalledWith(
      'workspace', 'inspection', [candidates[0].path, candidates[1].path],
    );
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('shows progress and removes the workspace only after complete success', async () => {
    /// @case Select both clean worktrees and opt in to removing the workspace after deletion.
    /// @expect Keep controls locked during progress, then remove the empty workspace and navigate.
    const candidates = [candidate('first'), candidate('second')];
    const {
      wrapper,
      service,
      router,
      app,
    } = await openDialog(candidates);
    const pending = Promise.withResolvers<WorktreeDeletionResult>();
    service.deleteWorktree.mockImplementation((_token, progress) => {
      progress({
        phase: WorktreeDeletionPhase.scan,
        worktreePath: candidates[0].path,
        completed: 0,
        total: 2,
      } satisfies WorktreeDeletionProgress);
      return pending.promise;
    });
    await wrapper.get('[data-remove-workspace]').setValue(true);
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(wrapper.get('.execution').text()).toContain('Deleted 0 / 2');
    expect(wrapper.get<HTMLButtonElement>('footer button').element.disabled).toBe(true);
    expect(service.remove).not.toHaveBeenCalled();
    pending.resolve({ deleted: candidates.map((entry) => entry.path),
      remaining: [],
      recordErrors: [] });
    await vi.waitFor(() => {
      expect(service.remove).toHaveBeenCalledWith('workspace', true);
      expect(router.currentRoute.value.name).toBe(RouteName.workspaceStarter);
      expect(app.deletionVersion.value).toBe(1);
    });
  });

  it('identifies the worktree even when only one workspace target is being deleted', async () => {
    /// @case A workspace batch contains one selected worktree while link collection is running.
    /// @expect Keep the project and path visible, with the current operation shown once.
    const { wrapper, service } = await openDialog();
    const pending = Promise.withResolvers<WorktreeDeletionResult>();
    service.deleteWorktree.mockImplementation((_token, progress) => {
      progress({
        phase: WorktreeDeletionPhase.scan,
        worktreePath: 'C:/temporary/safe',
        completed: 0,
        total: 1,
      });
      return pending.promise;
    });
    try {
      await wrapper.get('button.destructive').trigger('click');
      await flushPromises();
      const progress = wrapper.get('.execution');
      expect(progress.text()).toContain('C:/temporary/safe');
      expect(progress.text().split('Collect symbolic links and junctions')).toHaveLength(2);
    } finally {
      pending.resolve({ deleted: ['C:/temporary/safe'], remaining: [], recordErrors: [] });
      await flushPromises();
    }
  });

  it('retains the selected scope after a partial deletion', async () => {
    /// @case One of two scoped projects is deleted and removed from the workspace before retry.
    /// @expect Request only the surviving project ID and never expose whole-workspace removal.
    const entries = [candidate('first'), candidate('second')];
    const { wrapper, service } = await openDialog(entries, undefined, ['first', 'second']);
    service.deleteWorktree.mockResolvedValueOnce({
      deleted: [entries[0].path],
      remaining: [entries[1].path],
      recordErrors: [],
      failed: { path: entries[1].path, error: 'File is busy' },
    });
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    service.inspectWorkspaceWorktreeDeletion.mockResolvedValueOnce({
      token: 'remaining',
      candidates: [entries[1]],
    });
    await wrapper.get('[data-retry-workspace]').trigger('click');
    await flushPromises();
    expect(service.inspectWorkspaceWorktreeDeletion).toHaveBeenLastCalledWith(
      'workspace', expect.any(AbortSignal), ['second'],
    );
    expect(wrapper.find('[data-remove-workspace]').exists()).toBe(false);
    expect(wrapper.findAll('.workspace-targets .target-name').map((name) => name.text()))
      .toEqual(['second']);
  });

  it('keeps the workspace after a partial failure and checks only remaining worktrees on retry',
    async () => {
      /// @case Deleting the first worktree succeeds, then the second fails because it is busy.
      /// @expect Preserve the workspace, show the failure and prepare the remaining target anew.
      const candidates = [candidate('first'), candidate('second')];
      const { wrapper, service } = await openDialog(candidates);
      service.deleteWorktree.mockResolvedValueOnce({
        deleted: [candidates[0].path],
        remaining: [candidates[1].path],
        recordErrors: [],
        failed: { path: candidates[1].path, error: 'File is busy' },
      });
      await wrapper.get('[data-remove-workspace]').setValue(true);
      await wrapper.get('button.destructive').trigger('click');
      await flushPromises();
      expect(wrapper.text()).toContain('File is busy');
      expect(service.remove).not.toHaveBeenCalled();
      service.inspectWorkspaceWorktreeDeletion.mockResolvedValueOnce({ token: 'remaining',
        candidates: [candidates[1]] });
      await wrapper.get('[data-retry-workspace]').trigger('click');
      await flushPromises();
      const checks = wrapper.findAll<HTMLInputElement>('.workspace-targets input');
      expect(checks).toHaveLength(1);
      expect(checks[0].element.checked).toBe(true);
      expect(service.deleteWorktree).toHaveBeenCalledOnce();
    },
  );
});
