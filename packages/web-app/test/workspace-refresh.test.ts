// @vitest-environment happy-dom
import { createPinia } from 'pinia';
import { nextTick, ref, shallowRef } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitDiffType, GitRevisionKind } from '@glink/protocol/git';
import type {
  GlinkCatalog,
  WorkspaceCommit,
  WorkspaceDocument,
  WorkspaceProjectStatus,
} from '@glink/protocol/workspace';
import { appKey } from '../src/app-context.ts';
import WorkspaceRouteView from '../src/components/workspace/workspace-route-view.vue';
import WorkspacePage from '../src/components/workspace/workspace-page.vue';
import WorkspaceOutline from '../src/components/workspace/workspace-outline.vue';
import WorkspaceChangeList from '../src/components/workspace/workspace-change-list.vue';
import WorkspaceHistory from '../src/components/workspace/workspace-history.vue';
import WorkspaceCommitDetail from '../src/components/workspace/workspace-commit-detail.vue';

enableAutoUnmount(afterEach);

const change = { path: 'file.txt', type: GitDiffType.modified };

function openWorkspace() {
  const document: WorkspaceDocument = {
    version: 3,
    id: 'workspace',
    name: 'Workspace',
    createdAt: '2026-11-21T00:00:00Z',
    updatedAt: '2026-11-21T00:00:00Z',
    projects: ['alpha', 'beta', 'gamma'].map((id) => ({
      id,
      name: id,
      worktreePath: `C:/temporary/${id}`,
      enabled: true,
      settled: false,
      binding: { kind: GitRevisionKind.branch, revision: 'main' },
    })),
    connections: [],
  };
  const documents = new Map([[document.id, document]]);
  const commits: WorkspaceCommit[] = document.projects.map((project) => ({
    projectId: project.id,
    sha: `${project.id}-commit`,
    subject: `${project.name} change`,
    author: 'Test',
    authoredAt: '2026-11-21T00:00:00Z',
    parents: [],
  }));
  const service = {
    get: vi.fn((id: string) => Promise.resolve(structuredClone(documents.get(id)!))),
    status: vi.fn((id: string): Promise<WorkspaceProjectStatus[]> =>
      Promise.resolve(documents.get(id)!.projects.map((project) => ({
        projectId: project.id,
        staged: [],
        unstaged: [change],
        indexFingerprint: `${project.id}-index`,
        head: `${project.id}-head`,
      })))),
    history: vi.fn((_id: string, ids: readonly string[]) => Promise.resolve({
      commits: commits.filter((commit) => ids.includes(commit.projectId)),
      errors: [],
    })),
    diff: vi.fn().mockResolvedValue({ original: 'before', modified: 'after' }),
    changeIndex: vi.fn(),
  };
  const app = {
    deletionVersion: ref(0),
    workspaceService: service,
    catalog: shallowRef<GlinkCatalog>(),
    refreshCatalog: vi.fn(() => {
      app.catalog.value = {
        version: 1,
        home: 'C:/temporary/home',
        workspaces: [...documents.values()].map((entry) => ({
          id: entry.id,
          name: entry.name,
          fileName: `${entry.id}.glink-workspace.yaml`,
          projectCount: entry.projects.length,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
        })),
      };
      return Promise.resolve();
    }),
    gitService: {},
  };
  const wrapper = mount(WorkspaceRouteView, {
    props: { name: document.name },
    global: {
      plugins: [createPinia()],
      provide: { [appKey as symbol]: app },
      stubs: {
        RouterLink: true,
        GitFileDiff: {
          props: ['path', 'diff', 'error'],
          template: '<section data-diff><div data-reader>{{ path }}</div></section>',
        },
        WorkspaceCommitDetail: true,
        WorkspaceProjectGraph: true,
        VTooltip: { inheritAttrs: false, template: '<slot name="activator" :props="{}" />' },
        VMenu: true,
        VList: true,
        VListItem: true,
      },
    },
  });
  return {
    app,
    service,
    document,
    documents,
    wrapper,
  };
}

describe('Workspace state after worktree deletion', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('keeps the page and reading context while deletion data refreshes', async () => {
    /// @case The user reads beta while an unrelated alpha worktree is deleted.
    /// @expect Refresh data in place, preserving the mounted page and beta reading context.
    const {
      app,
      service,
      documents,
      document,
      wrapper,
    } = openWorkspace();
    await flushPromises();
    wrapper.getComponent(WorkspaceOutline).vm.$emit('select', 'beta', new MouseEvent('click'));
    await nextTick();
    wrapper.findAllComponents(WorkspaceChangeList)[0].vm.$emit('select', 'beta', change);
    await flushPromises();
    await wrapper.get('input[aria-label="Workspace commit message"]').setValue('Draft message');
    await wrapper.get('[aria-label="Expand project graph"]').trigger('click');
    await wrapper.get('.workspace-content > [role="separator"]')
      .trigger('keydown', { key: 'ArrowRight' });
    const page = wrapper.getComponent(WorkspacePage).element;
    const reader = wrapper.get('[data-reader]').element;
    reader.scrollTop = 123;
    const updated = { ...document, projects: document.projects.slice(1) };
    documents.set(document.id, updated);
    let finish!: (value: WorkspaceDocument) => void;
    service.get.mockImplementationOnce(() => new Promise<WorkspaceDocument>((fulfill) => {
      finish = fulfill;
    }));
    app.deletionVersion.value++;
    try {
      await flushPromises();
      expect(wrapper.getComponent(WorkspacePage).element).toBe(page);
      expect(wrapper.get('[data-reader]').element).toBe(reader);
    } finally {
      finish(updated);
      await flushPromises();
    }
    expect(wrapper.getComponent(WorkspacePage).element).toBe(page);
    expect(wrapper.getComponent(WorkspaceOutline).props('selected')).toEqual(['beta']);
    expect(wrapper.get('[data-reader]').element).toBe(reader);
    expect(reader.scrollTop).toBe(123);
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Workspace commit message"]')
      .element.value).toBe('Draft message');
    expect(wrapper.find('.graph-drawer').exists()).toBe(true);
    expect(wrapper.get('.workspace-content > [role="separator"]').attributes('aria-valuenow'))
      .toBe('34');
    expect(wrapper.getComponent(WorkspaceOutline).props('workspace').projects
      .map((project: { id: string }) => project.id)).toEqual(['beta', 'gamma']);
  });

  it('drops a deleted project selection and diff without clearing the commit draft', async () => {
    /// @case The selected beta project and its open diff are deleted.
    /// @expect Discard beta state, select a remaining project, and retain the page's commit draft.
    const {
      app,
      documents,
      document,
      wrapper,
    } = openWorkspace();
    await flushPromises();
    wrapper.getComponent(WorkspaceOutline).vm.$emit('select', 'beta', new MouseEvent('click'));
    await nextTick();
    wrapper.findAllComponents(WorkspaceChangeList)[0].vm.$emit('select', 'beta', change);
    await flushPromises();
    await wrapper.get('input[aria-label="Workspace commit message"]').setValue('Keep this draft');
    documents.set(document.id, {
      ...document,
      projects: document.projects.filter((project) => project.id !== 'beta'),
    });
    app.deletionVersion.value++;
    await flushPromises();
    expect(wrapper.find('[data-diff]').exists()).toBe(false);
    expect(wrapper.getComponent(WorkspaceOutline).props('selected')).toEqual(['alpha']);
    expect(wrapper.getComponent(WorkspaceOutline).props('statuses')
      .map((status: WorkspaceProjectStatus) => status.projectId)).toEqual(['alpha', 'gamma']);
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Workspace commit message"]')
      .element.value).toBe('Keep this draft');
  });

  it('keeps the history tab and selected surviving commit after deletion', async () => {
    /// @case The user reads a beta commit while alpha is deleted.
    /// @expect Keep the history view and its selection, scroll position and commit detail instance.
    const {
      app,
      documents,
      document,
      wrapper,
    } = openWorkspace();
    await flushPromises();
    wrapper.getComponent(WorkspaceOutline).vm.$emit('select', 'beta', new MouseEvent('click'));
    await flushPromises();
    await wrapper.findAll('.mainbar > button')[1].trigger('click');
    const history = wrapper.getComponent(WorkspaceHistory);
    const detail = wrapper.get('workspace-commit-detail-stub').element;
    history.element.scrollTop = 87;
    documents.set(document.id, { ...document, projects: document.projects.slice(1) });
    app.deletionVersion.value++;
    await flushPromises();
    expect(wrapper.getComponent(WorkspaceHistory).element).toBe(history.element);
    expect(wrapper.getComponent(WorkspaceHistory).props('modelValue')?.[0].sha).toBe('beta-commit');
    expect(history.element.scrollTop).toBe(87);
    expect(wrapper.get('workspace-commit-detail-stub').element).toBe(detail);
    expect(wrapper.findAll('.mainbar > button')[1].classes()).toContain('active');
  });

  it('passes both selected workspace commits to the Changes panel', async () => {
    /// @case Ctrl-select two commits in the same workspace project.
    /// @expect Compare the older snapshot to the newer snapshot in the shared detail panel.
    const { wrapper, service } = openWorkspace();
    await flushPromises();
    service.history.mockResolvedValue({
      commits: ['new', 'old'].map((sha) => ({
        projectId: 'alpha',
        sha,
        subject: sha,
        author: 'Fixture',
        authoredAt: '2026-11-30T00:00:00Z',
        parents: sha === 'new' ? ['old'] : [],
      })),
      errors: [],
    });
    await wrapper.get('[aria-label="Refresh workspace"]').trigger('click');
    await flushPromises();
    await wrapper.findAll('.mainbar > button')[1].trigger('click');
    const rows = wrapper.getComponent(WorkspaceHistory).findAll('.commit-row');
    await rows[1].trigger('click', { ctrlKey: true });
    expect(wrapper.getComponent(WorkspaceCommitDetail).props('sha')).toBe('new');
    expect(wrapper.getComponent(WorkspaceCommitDetail).props('baseSha')).toBe('old');
    expect(rows.filter((row) => row.attributes('aria-selected') === 'true')).toHaveLength(2);
  });

  it('does not compare commits belonging to different workspace projects', async () => {
    /// @case Two selected commits belong to different projects in the workspace history.
    /// @expect Explain the scope constraint rather than compare against the wrong Git repository.
    const { wrapper } = openWorkspace();
    await flushPromises();
    wrapper.getComponent(WorkspaceOutline).vm.$emit(
      'select', 'beta', new MouseEvent('click', { shiftKey: true }),
    );
    await flushPromises();
    await wrapper.findAll('.mainbar > button')[1].trigger('click');
    const rows = wrapper.getComponent(WorkspaceHistory).findAll('.commit-row');
    await rows[1].trigger('click', { ctrlKey: true });
    expect(wrapper.find('workspace-commit-detail-stub').exists()).toBe(false);
    expect(wrapper.text()).toContain('Select two commits from the same project to compare.');
    await rows[1].trigger('click', { ctrlKey: true });
    expect(wrapper.find('workspace-commit-detail-stub').exists()).toBe(true);
  });

  it('keeps the page and draft when data refresh fails', async () => {
    /// @case The server cannot reload workspace data after deletion.
    /// @expect Keep the existing page and draft, with a visible error and refresh control.
    const { app, service, wrapper } = openWorkspace();
    await flushPromises();
    const page = wrapper.getComponent(WorkspacePage).element;
    await wrapper.get('input[aria-label="Workspace commit message"]').setValue('Unsaved');
    service.get.mockRejectedValueOnce(new Error('Workspace refresh unavailable.'));
    app.deletionVersion.value++;
    await flushPromises();
    expect(wrapper.getComponent(WorkspacePage).element).toBe(page);
    expect(wrapper.get('[role="alert"]').text()).toContain('Workspace refresh unavailable.');
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Workspace commit message"]')
      .element.value).toBe('Unsaved');
    expect(wrapper.get('[aria-label="Refresh workspace"]').isVisible()).toBe(true);
  });

  it('keeps surviving multi-selected projects and their open diff', async () => {
    /// @case Beta and gamma are selected, gamma is being read, then beta is deleted.
    /// @expect Keep gamma selected and preserve its diff
    /// rather than selecting an unrelated project.
    const {
      app,
      documents,
      document,
      wrapper,
    } = openWorkspace();
    await flushPromises();
    const projects = wrapper.findAll('.project-pick');
    await projects[1].trigger('click');
    await projects[2].trigger('click', { ctrlKey: true });
    await wrapper.get('#changes-false-gamma [role="treeitem"]').trigger('click');
    await flushPromises();
    const reader = wrapper.get('[data-reader]').element;
    documents.set(document.id, {
      ...document,
      projects: document.projects.filter((project) => project.id !== 'beta'),
    });
    app.deletionVersion.value++;
    await flushPromises();
    expect(wrapper.getComponent(WorkspaceOutline).props('selected')).toEqual(['gamma']);
    expect(wrapper.get('[data-reader]').element).toBe(reader);
    expect(wrapper.get('[aria-label="Workspace unstaged"] [role="treeitem"]')
      .attributes('aria-selected')).toBe('true');
  });

  it('keeps workspace navigation separate from a pending deletion refresh', async () => {
    /// @case The user changes workspace while the old workspace's deletion refresh is pending.
    /// @expect Open the new workspace with its own state; late data must not replace it.
    const {
      app,
      service,
      documents,
      document,
      wrapper,
    } = openWorkspace();
    await flushPromises();
    await wrapper.get('input[aria-label="Workspace commit message"]').setValue('Old draft');
    const other: WorkspaceDocument = { ...document, id: 'other', name: 'Other workspace' };
    documents.set(other.id, other);
    let finish!: (value: WorkspaceDocument) => void;
    service.get.mockImplementationOnce(() => new Promise<WorkspaceDocument>((fulfill) => {
      finish = fulfill;
    }));
    app.deletionVersion.value++;
    await flushPromises();
    try {
      await wrapper.setProps({ name: other.name });
      await flushPromises();
      expect(wrapper.getComponent(WorkspaceOutline).props('workspace').id).toBe(other.id);
      expect(wrapper.get<HTMLInputElement>('input[aria-label="Workspace commit message"]')
        .element.value).toBe('');
    } finally {
      finish(document);
      await flushPromises();
    }
    expect(wrapper.getComponent(WorkspaceOutline).props('workspace').id).toBe(other.id);
  });
});

describe('Workspace background refresh on focus', () => {
  beforeEach(() => localStorage.clear());

  it('coalesces focus events without disabling or replacing the existing view', async () => {
    /// @case A loaded workspace refreshes slowly while its selected file and draft are being read.
    /// @expect Keep the reader, selection and stage control; repeated focus shares the read.
    const { wrapper, service, document } = openWorkspace();
    await flushPromises();
    wrapper.findAllComponents(WorkspaceChangeList)[0].vm.$emit('select', 'alpha', change);
    await flushPromises();
    await wrapper.get('[aria-label="Workspace commit message"]').setValue('Workspace draft');
    const reader = wrapper.get('[data-reader]').element;
    const initialReads = service.get.mock.calls.length;
    const response = Promise.withResolvers<WorkspaceDocument>();
    service.get.mockReturnValue(response.promise);
    try {
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      expect(service.get).toHaveBeenCalledTimes(initialReads + 1);
      const stage = wrapper.get<HTMLButtonElement>('[aria-label="Stage alpha: file.txt"]');
      expect(stage.element.disabled).toBe(false);
      expect(wrapper.get('[data-reader]').element).toBe(reader);
    } finally {
      response.resolve(structuredClone(document));
      await flushPromises();
    }
    expect(wrapper.get('[data-reader]').element).toBe(reader);
    expect(wrapper.get<HTMLInputElement>('[aria-label="Workspace commit message"]').element.value)
      .toBe('Workspace draft');
  });

  it('keeps a confirmed empty history visible during background refresh', async () => {
    /// @case An empty workspace history is revalidated after the window receives focus.
    /// @expect Keep the empty result visible rather than replacing it with Reading commits.
    const { wrapper, service } = openWorkspace();
    await flushPromises();
    service.history.mockResolvedValue({ commits: [], errors: [] });
    await wrapper.get('[aria-label="Refresh workspace"]').trigger('click');
    await flushPromises();
    await wrapper.findAll('.mainbar > button')[1].trigger('click');
    const response = Promise.withResolvers<{ commits: WorkspaceCommit[]; errors: [] }>();
    service.history.mockReturnValueOnce(response.promise);
    try {
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      expect(wrapper.getComponent(WorkspaceHistory).text())
        .toBe('No commits between baseline and HEAD');
    } finally {
      response.resolve({ commits: [], errors: [] });
      await flushPromises();
    }
  });

  it('ignores a pre-stage refresh after index changes have completed', async () => {
    /// @case Staging completes before the workspace's older refresh response arrives.
    /// @expect Keep the new staged file rather than restoring the pre-stage unstaged list.
    const { wrapper, service, document } = openWorkspace();
    await flushPromises();
    service.changeIndex.mockResolvedValue({
      projectId: 'alpha',
      staged: [change],
      unstaged: [],
      indexFingerprint: 'staged-index',
      head: 'alpha-head',
    });
    const response = Promise.withResolvers<WorkspaceDocument>();
    service.get.mockReturnValueOnce(response.promise);
    try {
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      await wrapper.get('[aria-label="Stage alpha: file.txt"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[aria-label="Unstage alpha: file.txt"]').exists()).toBe(true);
    } finally {
      response.resolve(structuredClone(document));
      await flushPromises();
    }
    expect(wrapper.find('[aria-label="Unstage alpha: file.txt"]').exists()).toBe(true);
    expect(wrapper.find('[aria-label="Stage alpha: file.txt"]').exists()).toBe(false);
  });

  it('advances to a visible workspace change after staging with tests hidden', async () => {
    /// @case An unstaged test lies between two source files in a workspace project's tree.
    /// @expect Stage the first source and select the second source rather than the hidden test.
    const { wrapper, service, document } = openWorkspace();
    await flushPromises();
    const files = ['src/a.ts', 'src/b.test.ts', 'src/c.ts'].map((path) => ({
      path,
      type: GitDiffType.modified,
    }));
    service.status.mockResolvedValue(document.projects.map((project) => ({
      projectId: project.id,
      staged: [],
      unstaged: project.id === 'alpha' ? files : [change],
      indexFingerprint: `${project.id}-index`,
      head: `${project.id}-head`,
    })));
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    await wrapper.get('[aria-label="Workspace unstaged"] header button').trigger('click');
    service.changeIndex.mockResolvedValue({
      projectId: 'alpha',
      staged: [files[0]],
      unstaged: files.slice(1),
      indexFingerprint: 'new-index',
      head: 'alpha-head',
    });
    await wrapper.get('[aria-label="Stage alpha: src/a.ts"]').trigger('click');
    await flushPromises();
    expect(service.changeIndex).toHaveBeenCalledOnce();
    expect(wrapper.get('[aria-label="Workspace unstaged"] [title="src/c.ts"]')
      .attributes('aria-selected')).toBe('true');
    expect(wrapper.find('[aria-label="Stage alpha: src/b.test.ts"]').exists()).toBe(false);
  });
});
