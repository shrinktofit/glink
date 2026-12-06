// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitRevisionKind } from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import WorkspaceOutline from '../src/components/workspace/workspace-outline.vue';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';
import ShellOpenDialog from '../src/components/shell-open-dialog.vue';
import { GitView } from '../src/components/git/git-navigation.ts';
import { useShellStore } from '../src/shell/shell-store.ts';
import { WorkspaceService } from '../src/workspace/workspace-service.ts';
import { appKey } from '../src/app-context.ts';
import { RouteName } from '../src/router.ts';

enableAutoUnmount(afterEach);
beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});
afterEach(() => vi.restoreAllMocks());

const workspace: WorkspaceDocument = {
  version: 3,
  id: 'workspace',
  name: 'Workspace',
  createdAt: '',
  updatedAt: '',
  projects: ['alpha', 'beta', 'gamma'].map((name) => ({
    id: name,
    name,
    worktreePath: `C:/temporary/${name}`,
    enabled: true,
    settled: false,
    binding: { kind: GitRevisionKind.branch, revision: 'refs/heads/main' },
  })),
  connections: [],
};

describe('Open selected worktrees in VS Code without navigating away from Glink', () => {
  it.each(['alpha', 'gamma'])('uses selected roots or the unselected context target: %s',
    async (target) => {
      /// @case Alpha and beta are selected; the context menu opens on alpha or unselected gamma.
      /// @expect Open the selected pair only for alpha, dismiss the menu, and retain Glink's route.
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
      const router = createRouter({ history: createMemoryHistory(),
        routes: [
          { path: '/workspace/:name',
            name: RouteName.workspace,
            component: { template: '<main />' } },
          { path: '/worktree/:worktreePath',
            name: RouteName.worktree,
            component: { template: '<main />' } },
        ] });
      await router.push({ name: RouteName.workspace, params: { name: workspace.name } });
      const wrapper = mount(WorkspaceOutline, {
        props: {
          workspace,
          statuses: [],
          selected: ['alpha', 'beta'],
          busy: false,
          service: new WorkspaceService('C:/temporary/home'),
        },
        global: { plugins: [createPinia(), router] },
      });
      await wrapper.findAll('.project-row').find((row) => row.text().includes(target))!
        .trigger('contextmenu');
      await wrapper.findAll('[role="menuitem"]')
        .find((item) => item.text() === 'Open in VS Code')!.trigger('click');
      await flushPromises();
      expect(fetch).toHaveBeenCalledOnce();
      const [url, input] = fetch.mock.calls[0];
      expect(url).toBe('/api/shell/vscode/open');
      expect(JSON.parse(input!.body as string)).toEqual({
        directories: target === 'alpha'
          ? ['C:/temporary/alpha', 'C:/temporary/beta']
          : ['C:/temporary/gamma'],
      });
      expect(wrapper.find('[role="menu"]').exists()).toBe(false);
      expect(wrapper.findAll('.project-row.selected')).toHaveLength(2);
      expect(router.currentRoute.value.name).toBe(RouteName.workspace);
    },
  );

  it('opens a repository worktree and dismisses its context menu', async () => {
    /// @case The user right-clicks an existing worktree in the repository sidebar.
    /// @expect Open its exact directory externally without emitting internal repository navigation.
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    const wrapper = mount(GitRepositorySidebar, {
      props: {
        repoPath: 'C:/temporary/main',
        modelValue: GitView.history,
        changeCount: 0,
        busy: false,
        canGoBack: false,
        overview: {
          rootPath: 'C:/temporary/main',
          worktrees: [{
            path: 'C:/temporary/topic',
            head: 'a'.repeat(40),
            branch: 'topic',
            current: false,
            detached: false,
            bare: false,
            locked: false,
            prunable: false,
          }],
          branches: [],
          tags: [],
          remotes: [],
          stashes: [],
          submodules: [],
        },
      },
      global: { plugins: [createPinia()], provide: { [appKey as symbol]: {} } },
    });
    await wrapper.get('button[title="C:/temporary/topic"]').trigger('contextmenu');
    await wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Open in VS Code')!.trigger('click');
    await flushPromises();
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({
      directories: ['C:/temporary/topic'],
    });
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(wrapper.emitted('openRepository')).toBeUndefined();
  });

  it('retains failed roots for retry and closes after success', async () => {
    /// @case Opening two roots fails; the user specifies an editor location and retries.
    /// @expect Retry those roots, prevent duplicate requests, and dismiss only after success.
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      error: 'VS Code was removed',
      applicationPath: 'C:/old/Code.exe',
    }, { status: 500 }));
    const editor = useShellStore();
    await editor.openInVisualStudioCode(['C:/parent', 'C:/parent/child']);
    const wrapper = mount(defineComponent({
      components: { ShellOpenDialog },
      setup: () => ({ editor }),
      template: '<shell-open-dialog v-if="editor.failedDirectories.length" />',
    }));
    expect(wrapper.get('[role="alert"]').text()).toBe('VS Code was removed');
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('C:/old/Code.exe');
    await wrapper.get('input').setValue('C:/portable/Code.exe');
    const pending = Promise.withResolvers<Response>();
    fetch.mockReturnValueOnce(pending.promise);
    await wrapper.get('form').trigger('submit');
    expect(wrapper.findAll<HTMLButtonElement>('button').every((button) =>
      button.element.disabled)).toBe(true);
    await wrapper.get('form').trigger('submit');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({
      directories: ['C:/parent', 'C:/parent/child'],
      applicationPath: 'C:/portable/Code.exe',
    });
    pending.resolve(Response.json({}));
    await flushPromises();
    expect(wrapper.find('dialog').exists()).toBe(false);
    expect(editor.error).toBe('');
  });
});
