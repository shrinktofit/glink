// @vitest-environment happy-dom
import { createPinia } from 'pinia';
import { effectScope } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitDiffType, GitRevisionKind, type GitFileChange } from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import GitChangeList from '../src/components/git/git-change-list.vue';
import WorkspaceChangeList from '../src/components/workspace/workspace-change-list.vue';
import { createFileTreeSelection } from '../src/components/file-tree-selection.ts';
import { gitRepoServiceKey } from '../src/git/git-repo-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());

const scopes: Array<ReturnType<typeof effectScope>> = [];
afterEach(() => {
  for (const scope of scopes.splice(0)) {
    scope.stop();
  }
});

const stubs = {
  VTooltip: { inheritAttrs: false, template: '<slot name="activator" :props="{}" />' },
  VMenu: { inheritAttrs: false, template: '<div><slot /></div>' },
  VList: { template: '<div><slot /></div>' },
  VListItem: { template: '<button><slot /></button>' },
};
const files: GitFileChange[] = [
  { path: 'src/main.ts', type: GitDiffType.modified },
  { path: 'src/main.test.ts', type: GitDiffType.modified },
  { path: 'tests/nested/helper.ts', type: GitDiffType.added },
  { path: '__fixtures__/data.json', type: GitDiffType.deleted },
  { path: 'tests/client.generated.ts', type: GitDiffType.modified },
];

function fileSelection(groups: string[]) {
  const scope = effectScope();
  scopes.push(scope);
  return scope.run(() => createFileTreeSelection(groups))!;
}

function openRepositoryList(staged = false, pinia = createPinia(), items = files) {
  const selection = fileSelection(['']);
  const wrapper = mount(GitChangeList, {
    props: {
      items,
      staged,
      selection,
      pendingPaths: [],
      busy: false,
      loading: false,
      ready: true,
    },
    global: {
      plugins: [pinia],
      provide: { [gitRepoServiceKey as symbol]: { repoPath: 'C:/temporary/repo' } },
      stubs,
    },
  });
  return { wrapper, selection };
}

describe('Hide tests in local change lists', () => {
  it('filters paths without changing Git operations or total change counts', async () => {
    /// @case An unstaged list contains source, tests, fixtures and generated files inside tests.
    /// @expect Hide test-related rows, preserve generated rows, and do not emit an index action.
    const { wrapper } = openRepositoryList();
    const toggle = wrapper.get('header button[aria-label="Hide test files"]');
    expect(toggle.find('svg').exists()).toBe(true);
    expect(toggle.text()).toBe('');
    await toggle.trigger('click');
    expect(toggle.text()).toBe('3');
    expect(toggle.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[role="treeitem"][title="src/main.ts"]').exists()).toBe(true);
    expect(wrapper.find('[role="treeitem"][title="src/main.test.ts"]').exists()).toBe(false);
    expect(wrapper.find('[title="__fixtures__/data.json"]').exists()).toBe(false);
    expect(wrapper.find('[title="tests/client.generated.ts"]').exists()).toBe(true);
    expect(wrapper.get('header small').text()).toBe(String(files.length));
    expect(wrapper.emitted('changeIndex')).toBeUndefined();
    await toggle.trigger('click');
    expect(toggle.text()).toBe('');
    expect(wrapper.find('[role="treeitem"][title="src/main.test.ts"]').exists()).toBe(true);
  });

  it('stages only eligible test files from the toggle context menu', async () => {
    /// @case Tests include one blocked pointer, generated code, and ordinary source files.
    /// @expect Stage only eligible tests in one batch, without changing the hide preference.
    const { wrapper } = openRepositoryList(false, createPinia(), [
      ...files,
      {
        path: 'tests/blocked',
        type: GitDiffType.modified,
        stageBlockedReason: 'Dirty submodule',
      },
    ]);
    const toggle = wrapper.get('header button[aria-label="Hide test files"]');
    await toggle.trigger('contextmenu');
    expect(wrapper.get('[role="menuitem"]').text()).toBe('Stage 3 test files');
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('changeIndex')).toEqual([[{
      scope: 'paths',
      paths: ['src/main.test.ts', 'tests/nested/helper.ts', '__fixtures__/data.json'],
    },
    'stage']]);
    expect(toggle.attributes('aria-pressed')).toBe('false');
    await wrapper.setProps({ pendingPaths: ['src/main.test.ts'] });
    await toggle.trigger('contextmenu');
    expect(wrapper.get<HTMLButtonElement>('[role="menuitem"]').element.disabled).toBe(true);
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('changeIndex')).toHaveLength(1);
  });

  it('keeps zero-test staging disabled and omits the zero badge', async () => {
    /// @case Filtering is enabled for a list containing no test-related files.
    /// @expect Keep the icon without a zero count and never send a test staging request.
    const { wrapper } = openRepositoryList(false, createPinia(), [files[0]]);
    const toggle = wrapper.get('header button[aria-label="Hide test files"]');
    await toggle.trigger('click');
    expect(toggle.text()).toBe('');
    await toggle.trigger('contextmenu');
    expect(wrapper.get<HTMLButtonElement>('[role="menuitem"]').element.disabled).toBe(true);
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('changeIndex')).toBeUndefined();
  });

  it('preserves hidden folder state and prunes hidden multiselection', async () => {
    /// @case Collapse a tests-only subtree, select a source and a test, then hide and show tests.
    /// @expect Keep the subtree collapsed and remove hidden test rows from bulk selection.
    const { wrapper, selection } = openRepositoryList();
    await wrapper.get('button[aria-label="Collapse tests/nested"]').trigger('click');
    await wrapper.get('[role="treeitem"][title="src/main.ts"]').trigger('click');
    await wrapper.get('[role="treeitem"][title="src/main.test.ts"]')
      .trigger('click', { ctrlKey: true });
    expect(selection.selectedEntries.value.map((entry) => entry.path))
      .toEqual(['src/main.test.ts', 'src/main.ts']);
    const toggle = wrapper.get('header button[aria-label="Hide test files"]');
    await toggle.trigger('click');
    expect(selection.selectedEntries.value.map((entry) => entry.path)).toEqual(['src/main.ts']);
    await toggle.trigger('click');
    expect(wrapper.get('[role="treeitem"][title="tests/nested"]')
      .attributes('aria-expanded')).toBe('false');
  });

  it('remembers unstaged filtering across mounts while leaving staged unchanged', async () => {
    /// @case Enable unstaged filtering, view staged, and reopen with a fresh Pinia instance.
    /// @expect Persist the unstaged preference locally without filtering or adding a staged toggle.
    const pinia = createPinia();
    const staged = openRepositoryList(true, pinia).wrapper;
    const unstaged = openRepositoryList(false, pinia).wrapper;
    await unstaged.get('header button[aria-label="Hide test files"]').trigger('click');
    await flushPromises();
    expect(staged.find('[role="treeitem"][title="src/main.test.ts"]').exists()).toBe(true);
    expect(staged.find('header button[aria-label="Hide test files"]').exists()).toBe(false);
    staged.unmount();
    unstaged.unmount();
    const reopened = openRepositoryList().wrapper;
    expect(reopened.get('header button[aria-label="Hide test files"]')
      .attributes('aria-pressed')).toBe('true');
    expect(reopened.find('[role="treeitem"][title="src/main.test.ts"]').exists()).toBe(false);
  });

  it('distinguishes an entirely filtered list from an empty unstaged area', async () => {
    /// @case All unstaged changes are test files and the user enables the filter.
    /// @expect Report hidden test files, retain the real total and allow restoring the list.
    const { wrapper } = openRepositoryList(false, createPinia(), [files[1]]);
    const toggle = wrapper.get('header button[aria-label="Hide test files"]');
    await toggle.trigger('click');
    expect(wrapper.find('[role="treeitem"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Test files are hidden');
    expect(wrapper.get('header small').text()).toBe('1');
    await toggle.trigger('click');
    expect(wrapper.find('[role="treeitem"]').exists()).toBe(true);
  });

  it('filters workspace groups while keeping errors and project actions', async () => {
    /// @case A workspace has mixed changes, a tests-only project and an unreadable project.
    /// @expect Filter empty groups, preserve errors, and keep Stage all scoped to a project.
    const projects = ['alpha', 'beta', 'gamma'].map((id) => ({
      id,
      name: id,
      worktreePath: `C:/temporary/${id}`,
      enabled: true,
      settled: false,
      binding: { kind: GitRevisionKind.branch, revision: 'main' },
    }));
    const workspace: WorkspaceDocument = {
      version: 3,
      id: 'workspace',
      name: 'Workspace',
      createdAt: '2026-11-30T00:00:00Z',
      updatedAt: '2026-11-30T00:00:00Z',
      projects,
      connections: [],
    };
    const wrapper = mount(WorkspaceChangeList, {
      props: {
        workspace,
        projectIds: projects.map((project) => project.id),
        statuses: [
          {
            projectId: 'alpha',
            unstaged: files,
            staged: [],
            indexFingerprint: 'alpha',
          },
          {
            projectId: 'beta',
            unstaged: [files[1]],
            staged: [],
            indexFingerprint: 'beta',
          },
          {
            projectId: 'gamma',
            unstaged: [],
            staged: [],
            indexFingerprint: 'gamma',
            error: 'Unavailable',
          },
        ],
        staged: false,
        selection: fileSelection(projects.map((project) => project.id)),
        pendingIndex: [],
        busy: false,
        loading: false,
      },
      global: { plugins: [createPinia()], stubs },
    });
    await wrapper.get('header button[aria-label="Hide test files"]').trigger('click');
    expect(wrapper.findAll('.group h3').map((heading) => heading.text()))
      .toEqual(['alpha5', 'gamma0']);
    expect(wrapper.get('[role="alert"]').text()).toBe('Unavailable');
    expect(wrapper.find('[title="src/main.test.ts"]').exists()).toBe(false);
    expect(wrapper.find('[title="src/main.ts"]').exists()).toBe(true);
    expect(wrapper.get('header small').text()).toBe('6');
    await wrapper.get('.group h3').trigger('contextmenu');
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('index')).toEqual([[[{ projectId: 'alpha', scope: 'worktree' }]]]);
    await wrapper.get('header button[aria-label="Hide test files"]').trigger('contextmenu');
    expect(wrapper.get('[role="menuitem"]').text()).toBe('Stage 4 test files');
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('index')![1]).toEqual([[
      {
        projectId: 'alpha',
        scope: 'paths',
        paths: ['src/main.test.ts', 'tests/nested/helper.ts', '__fixtures__/data.json'],
      },
      { projectId: 'beta', scope: 'paths', paths: ['src/main.test.ts'] },
    ]]);
    await wrapper.setProps({ projectIds: ['beta'] });
    await wrapper.get('header button[aria-label="Hide test files"]').trigger('contextmenu');
    expect(wrapper.get('[role="menuitem"]').text()).toBe('Stage 1 test file');
    await wrapper.get('[role="menuitem"]').trigger('click');
    expect(wrapper.emitted('index')![2]).toEqual([[
      { projectId: 'beta', scope: 'paths', paths: ['src/main.test.ts'] },
    ]]);
  });
});
