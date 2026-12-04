// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { h, provide, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VMenu } from 'vuetify/components/VMenu';
import { VList, VListItem } from 'vuetify/components/VList';
import {
  GitConflictCode,
  GitDiffType,
  GitRevisionKind,
  type GitFileChange,
} from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import FileTree from '../src/components/file-tree.vue';
import GitChangeList from '../src/components/git/git-change-list.vue';
import WorkspaceChangeList from '../src/components/workspace/workspace-change-list.vue';
import {
  createFileTreeSelection,
  fileTreeSelectionScopeKey,
} from '../src/components/file-tree-selection.ts';
import { gitRepoServiceKey } from '../src/git/git-repo-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const conflict: GitFileChange = {
  path: 'src/conflict.ts',
  type: GitDiffType.unmerged,
  conflict: { code: GitConflictCode.bothModified },
};
const files: GitFileChange[] = [
  conflict,
  { path: 'src/a.ts', type: GitDiffType.modified },
  { path: 'zz-last.ts', type: GitDiffType.modified },
];
const workspace: WorkspaceDocument = {
  version: 3,
  id: 'workspace',
  name: 'Workspace',
  createdAt: '',
  updatedAt: '',
  projects: [{
    id: 'project',
    name: 'Project',
    worktreePath: 'C:/temporary/repo',
    enabled: true,
    settled: false,
    binding: { kind: GitRevisionKind.branch, revision: 'main' },
  }],
  connections: [],
};

describe('File-tree reveal follows the previewed path, independently of row selection', () => {
  it.each([false, true])('does not scroll ordinary changes for a conflict; workspace: %s',
    async (workspaceMode) => {
      /// @case Select the last ordinary file, collapse src, then click a conflict above the tree.
      /// @expect Open the conflict without scrolling to the old row or expanding ordinary folders.
      const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
      const wrapper = mount({
        setup() {
          const selected = ref<string>();
          const selection = createFileTreeSelection([workspaceMode ? 'project' : '']);
          return () => workspaceMode
            ? h(WorkspaceChangeList, {
              workspace,
              projectIds: ['project'],
              statuses: [{
                projectId: 'project',
                unstaged: files,
                staged: [],
                indexFingerprint: 'index',
              }],
              selected: selected.value
                ? { projectId: 'project', path: selected.value, staged: false }
                : undefined,
              selection,
              staged: false,
              pendingIndex: [],
              busy: false,
              loading: false,
              onSelect: (_projectId, file) => {
                selected.value = file.path;
              },
            })
            : h(GitChangeList, {
              items: files,
              selectedPath: selected.value,
              selection,
              staged: false,
              pendingPaths: [],
              busy: false,
              loading: false,
              ready: true,
              onSelect: (file) => {
                selected.value = file.path;
              },
            });
        },
      }, {
        attachTo: document.body,
        global: {
          plugins: [createPinia()],
          components: { VMenu, VList, VListItem },
          provide: { [gitRepoServiceKey as symbol]: { repoPath: 'C:/temporary/repo' } },
        },
      });
      await wrapper.get('[role="treeitem"][title="zz-last.ts"]').trigger('click');
      await flushPromises();
      await wrapper.get('button[aria-label="Collapse src"]').trigger('click');
      await flushPromises();
      scrolled.mockClear();
      await wrapper.get(`.conflict-file[title="${conflict.path}"]`).trigger('click');
      await flushPromises();
      expect(wrapper.get('.conflict-file').classes()).toContain('selected');
      expect(scrolled).not.toHaveBeenCalled();
      expect(wrapper.find('[role="treeitem"][title="src/a.ts"]').exists()).toBe(false);
    },
  );

  it('reveals an external preview in a collapsed folder instead of the selected row', async () => {
    /// @case Preview src/a.ts externally while the last row remains selected and src is collapsed.
    /// @expect Expand src and scroll to the previewed file without changing the bulk selection.
    const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    const preview = ref<string>();
    const wrapper = mount({
      setup() {
        provide(fileTreeSelectionScopeKey, createFileTreeSelection(['']));
        return () => h(FileTree, {
          'items': files.filter((file) => !file.conflict),
          'revealSelection': true,
          'selectionGroup': '',
          'modelValue': preview.value,
          'onUpdate:modelValue': (path) => {
            preview.value = path;
          },
        });
      },
    }, { attachTo: document.body, global: { plugins: [createPinia()] } });
    await wrapper.get('[role="treeitem"][title="zz-last.ts"]').trigger('click');
    await wrapper.get('button[aria-label="Collapse src"]').trigger('click');
    await flushPromises();
    scrolled.mockClear();
    preview.value = 'src/a.ts';
    await flushPromises();
    expect(scrolled).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', inline: 'nearest' });
    expect(scrolled.mock.contexts[0]).toBe(wrapper.get('[title="src/a.ts"]').element);
    expect(wrapper.get('[title="zz-last.ts"]').attributes('aria-selected')).toBe('true');
  });
});
