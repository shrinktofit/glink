// @vitest-environment happy-dom
import { createPinia } from 'pinia';
import { effectScope } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitDiffType, GitRevisionKind } from '@glink/protocol/git';
import GitChangeList from '../src/components/git/git-change-list.vue';
import WorkspaceChangeList from '../src/components/workspace/workspace-change-list.vue';
import GitDiscardDialog from '../src/components/git/git-discard-dialog.vue';
import { GitService } from '../src/git/git-service.ts';
import { createFileTreeSelection } from '../src/components/file-tree-selection.ts';
import { gitRepoServiceKey } from '../src/git/git-repo-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(HTMLElement.prototype, 'showPopover', {
    configurable: true,
    value: vi.fn(),
  });
});
afterAll(() => Reflect.deleteProperty(HTMLElement.prototype, 'showPopover'));
const scopes: Array<ReturnType<typeof effectScope>> = [];
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop());
  vi.restoreAllMocks();
});
const stubs = {
  VTooltip: { inheritAttrs: false, template: '<slot name="activator" :props="{}" />' },
  VMenu: { inheritAttrs: false, template: '<div><slot /></div>' },
  VList: { template: '<div><slot /></div>' },
  VListItem: { template: '<button><slot /></button>' },
};

function openList(staged = false) {
  const scope = effectScope();
  scopes.push(scope);
  const selection = scope.run(() => createFileTreeSelection(['']))!;
  return mount(GitChangeList, {
    props: {
      staged,
      items: [
        { path: 'src/file.ts', type: GitDiffType.modified },
        { path: 'src/file.test.ts', type: GitDiffType.untracked },
        { path: 'other.txt', type: GitDiffType.modified },
      ],
      selection,
      pendingPaths: [],
      busy: false,
      loading: false,
      ready: true,
    },
    global: {
      plugins: [createPinia()],
      provide: { [gitRepoServiceKey as symbol]: { repoPath: 'C:/fixture' } },
      stubs,
    },
  });
}

describe('Discard from the unstaged file tree', () => {
  it('offers file discard and expands a folder without including its siblings', async () => {
    /// @case Open the file menu and then the containing folder menu with tests hidden.
    /// @expect Request only the clicked file, or all source changes under that folder.
    const list = openList();
    await list.get('[role="treeitem"][title="src/file.ts"]').trigger('contextmenu');
    const discard = () => list.findAll('[role="menuitem"]')
      .find((button) => button.text() === 'Discard changes…')!;
    expect(discard()).toBeDefined();
    await discard().trigger('click');
    expect(list.emitted('discard')).toEqual([[[{
      repoPath: 'C:/fixture',
      paths: ['src/file.ts'],
    }]]]);
    await list.get('header button[aria-label="Hide test files"]').trigger('click');
    await list.get('[role="treeitem"][title="src"]').trigger('contextmenu');
    await discard().trigger('click');
    expect(list.emitted('discard')?.[1]).toEqual([[{
      repoPath: 'C:/fixture',
      paths: ['src/file.ts', 'src/file.test.ts'],
    }]]);
  });

  it('does not offer discard in the staged list', async () => {
    /// @case Open the same file's menu in the staged area.
    /// @expect Keep unstage/copy actions and omit the destructive unstaged action.
    const list = openList(true);
    await list.get('[role="treeitem"][title="src/file.ts"]').trigger('contextmenu');
    expect(list.findAll('[role="menuitem"]').map((button) => button.text()))
      .toEqual(['Unstage', 'Copy path', 'Copy absolute path']);
  });

  it('disables discard while an index operation is running', async () => {
    /// @case Open the unstaged menu while another mutation holds the list busy.
    /// @expect A disabled command cannot start another discard.
    const list = openList();
    await list.setProps({ busy: true });
    await list.get('[role="treeitem"][title="src/file.ts"]').trigger('contextmenu');
    const discard = list.findAll('[role="menuitem"]')
      .find((button) => button.text() === 'Discard changes…')!;
    expect(discard).toBeDefined();
    expect(discard.attributes('disabled')).toBeDefined();
    await discard.trigger('click');
    expect(list.emitted('discard')).toBeUndefined();
  });

  it('keeps identical relative paths in different workspace projects separate', async () => {
    /// @case Select the same file in two workspace projects and open the menu on the selection.
    /// @expect The confirmation receives both files with their own worktree paths.
    const projects = ['alpha', 'beta'].map((id) => ({
      id,
      name: id,
      worktreePath: `C:/${id}`,
      enabled: true,
      settled: false,
      binding: { kind: GitRevisionKind.branch, revision: 'main' },
    }));
    const scope = effectScope();
    scopes.push(scope);
    const selection = scope.run(() => createFileTreeSelection(['alpha', 'beta']))!;
    const list = mount(WorkspaceChangeList, {
      props: {
        workspace: {
          version: 3,
          id: 'workspace',
          name: 'Workspace',
          createdAt: '',
          updatedAt: '',
          projects,
          connections: [],
        },
        projectIds: ['alpha', 'beta'],
        statuses: projects.map((project) => ({
          projectId: project.id,
          staged: [],
          unstaged: [{ path: 'file.txt', type: GitDiffType.modified }],
          indexFingerprint: project.id,
        })),
        staged: false,
        selection,
        pendingIndex: [],
        busy: false,
        loading: false,
      },
      global: { plugins: [createPinia()], stubs },
    });
    const files = list.findAll('[role="treeitem"][title="file.txt"]');
    await files[0].trigger('click');
    await files[1].trigger('click', { ctrlKey: true });
    await files[0].trigger('contextmenu');
    await list.findAll('[role="menuitem"]')
      .find((button) => button.text() === 'Discard changes…')!.trigger('click');
    expect(list.emitted('discard')).toEqual([[[
      { repoPath: 'C:/alpha', paths: ['file.txt'] },
      { repoPath: 'C:/beta', paths: ['file.txt'] },
    ]]]);
  });
});

describe('Discard confirmation', () => {
  function dialog() {
    const git = new GitService();
    const discard = vi.spyOn(git, 'discardChanges').mockResolvedValue({
      staged: [],
      unstaged: [],
      indexFingerprint: 'index',
    });
    const refresh = vi.fn().mockResolvedValue(undefined);
    const wrapper = mount(GitDiscardDialog, {
      props: { git, refresh, targets: [{ repoPath: 'C:/fixture', paths: ['file.txt'] }] },
      attachTo: document.body,
    });
    return { wrapper, discard, refresh };
  }

  it('does not write until explicitly confirmed and cancels without changing files', async () => {
    /// @case A discard confirmation is opened and cancelled.
    /// @expect Merely opening or cancelling the dialog never sends a Git write request.
    const { wrapper, discard, refresh } = dialog();
    expect(wrapper.text()).toContain('Staged changes are preserved.');
    expect(wrapper.get('li').text()).toBe('file.txt');
    expect(discard).not.toHaveBeenCalled();
    await wrapper.findAll('button').find((button) => button.text() === 'Cancel')!.trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(discard).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('prevents duplicate writes and refreshes the view after a failed discard', async () => {
    /// @case A confirmed discard is pending and then Git reports an error.
    /// @expect Keep the dialog open, show the error and refresh potentially changed files.
    const { wrapper, discard, refresh } = dialog();
    let fail!: (cause: Error) => void;
    discard.mockImplementation(() => new Promise((_fulfill, reject) => {
      fail = reject;
    }));
    const button = wrapper.get<HTMLButtonElement>('button.destructive');
    await button.trigger('click');
    expect(button.element.disabled).toBe(true);
    await button.trigger('click');
    expect(discard).toHaveBeenCalledExactlyOnceWith('C:/fixture', ['file.txt']);
    fail(new Error('File changed externally'));
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('File changed externally');
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(refresh).toHaveBeenCalledOnce();
    expect(button.element.disabled).toBe(true);
  });

  it('keeps the dialog busy until refreshed lists have removed discarded selections', async () => {
    /// @case Git finishes before the parent's asynchronous status refresh completes.
    /// @expect Do not close or unblock the old diff selection until that refresh settles.
    const { wrapper } = dialog();
    let finish!: () => void;
    const refresh = vi.fn(() => new Promise<void>((fulfill) => {
      finish = fulfill;
    }));
    await wrapper.setProps({ refresh });
    await wrapper.get('button.destructive').trigger('click');
    await flushPromises();
    expect(refresh).toHaveBeenCalledOnce();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.get<HTMLButtonElement>('button.destructive').element.disabled).toBe(true);
    finish();
    await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
