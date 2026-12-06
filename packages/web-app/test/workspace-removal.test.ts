// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { shallowRef } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appKey } from '../src/app-context.ts';
import { RouteName } from '../src/router.ts';
import WorkspaceActions from '../src/components/workspace/workspace-actions.vue';
import WorkspaceStarterPage from '../src/components/workspace/workspace-starter-page.vue';

enableAutoUnmount(afterEach);

async function setup(currentName = 'Workspace') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/workspaces',
        name: RouteName.workspaceStarter,
        component: { template: '<main />' },
      },
      {
        path: '/workspace/:name',
        name: RouteName.workspace,
        component: { template: '<main />' },
      },
    ],
  });
  await router.push({ name: RouteName.workspace, params: { name: currentName } });
  const workspace = { id: 'workspace-id', name: 'Workspace', projectCount: 2 };
  const catalog = shallowRef({ workspaces: [workspace] });
  const app = {
    router,
    catalog,
    refreshCatalog: vi.fn().mockResolvedValue(undefined),
    workspaceService: {
      remove: vi.fn().mockResolvedValue(undefined),
      deleteWorktree: vi.fn(),
    },
  };
  const global = {
    plugins: [createPinia(), router],
    provide: { [appKey as symbol]: app },
  };
  return {
    router,
    workspace,
    app,
    global,
  };
}

describe('Workspace removal through shared workspace actions', () => {
  it.each(['Workspace', 'Other workspace'])('confirms record-only deletion from %s',
    async (currentName) => {
      /// @case Open workspace actions and confirm deletion while viewing this or another workspace.
      /// @expect Require confirmation and keep worktrees.
      /// Leave the current workspace page only if that workspace was deleted.
      const {
        workspace,
        app,
        router,
        global,
      } = await setup(currentName);
      const pending = Promise.withResolvers<void>();
      app.workspaceService.remove.mockReturnValue(pending.promise);
      const wrapper = mount(WorkspaceActions, { props: { workspace },
        attachTo: document.body,
        global });
      await wrapper.get('.workspace-actions-trigger').trigger('click');
      await flushPromises();
      const action = wrapper.findAll('[role="menuitem"]')
        .find((button) => button.text() === 'Delete workspace…');
      expect(action).toBeDefined();
      await action!.trigger('click');
      await flushPromises();
      const dialog = wrapper.get<HTMLDialogElement>('dialog[open]');
      expect(dialog.text()).toContain('All worktrees will be kept');
      expect(app.workspaceService.remove).not.toHaveBeenCalled();

      await dialog.get('form').trigger('submit');
      expect(app.workspaceService.remove).toHaveBeenCalledExactlyOnceWith(workspace.id);
      expect(dialog.findAll('button').every((button) => button.element.disabled)).toBe(true);
      const cancel = new Event('cancel', { cancelable: true });
      dialog.element.dispatchEvent(cancel);
      expect(cancel.defaultPrevented).toBe(true);
      pending.resolve();
      await vi.waitFor(() => expect(wrapper.find('dialog').exists()).toBe(false));

      expect(app.workspaceService.deleteWorktree).not.toHaveBeenCalled();
      expect(app.refreshCatalog).toHaveBeenCalledOnce();
      expect(router.currentRoute.value.name).toBe(currentName === workspace.name
        ? RouteName.workspaceStarter
        : RouteName.workspace);
      if (currentName !== workspace.name) {
        expect(router.currentRoute.value.params.name).toBe(currentName);
      }
      expect(wrapper.find('dialog').exists()).toBe(false);
    },
  );

  it('keeps a failed removal open for retry and allows cancelling without changes', async () => {
    /// @case Cancel the confirmation, then retry after the server rejects an attempted deletion.
    /// @expect Cancel has no effects; a failure stays visible without navigating or deleting files.
    const {
      workspace,
      app,
      router,
      global,
    } = await setup();
    const wrapper = mount(WorkspaceActions, { props: { workspace },
      attachTo: document.body,
      global });
    await wrapper.get('.workspace-actions-trigger').trigger('click');
    await flushPromises();
    await wrapper.findAll('[role="menuitem"]')
      .find((button) => button.text() === 'Delete workspace…')!.trigger('click');
    await flushPromises();
    await wrapper.get('dialog button[type="button"]').trigger('click');
    expect(wrapper.find('dialog').exists()).toBe(false);
    expect(app.workspaceService.remove).not.toHaveBeenCalled();

    await wrapper.get('.workspace-actions-trigger').trigger('click');
    await flushPromises();
    await wrapper.findAll('[role="menuitem"]')
      .find((button) => button.text() === 'Delete workspace…')!.trigger('click');
    app.workspaceService.remove.mockRejectedValueOnce(new Error('Workspace file is busy'));
    await wrapper.get('dialog form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('dialog[open] [role="alert"]').text()).toContain('Workspace file is busy');
    expect(router.currentRoute.value.name).toBe(RouteName.workspace);
    expect(app.refreshCatalog).not.toHaveBeenCalled();
    expect(app.workspaceService.deleteWorktree).not.toHaveBeenCalled();

    await wrapper.get('dialog form').trigger('submit');
    await vi.waitFor(() => expect(wrapper.find('dialog').exists()).toBe(false));
    expect(app.workspaceService.remove).toHaveBeenCalledTimes(2);
    expect(wrapper.find('dialog').exists()).toBe(false);
    expect(router.currentRoute.value.name).toBe(RouteName.workspaceStarter);
  });

  it('uses the same confirmation for the workspace card remove button', async () => {
    /// @case Remove a workspace through its existing card shortcut on the workspace list page.
    /// @expect Keep the record-only confirmation and update the list when its owning card unmounts.
    const {
      app,
      router,
      global,
      workspace,
    } = await setup();
    await router.push({ name: RouteName.workspaceStarter });
    const wrapper = mount(WorkspaceStarterPage, { attachTo: document.body, global });
    await flushPromises();
    app.refreshCatalog.mockClear();
    app.refreshCatalog.mockImplementation(() => {
      app.catalog.value = { workspaces: [] };
      return Promise.resolve();
    });
    await wrapper.get('.workspace-card .remove').trigger('click');
    expect(wrapper.get('dialog[open]').text()).toContain('All worktrees will be kept');
    expect(app.workspaceService.remove).not.toHaveBeenCalled();
    await wrapper.get('dialog[open] form').trigger('submit');
    await flushPromises();
    expect(app.workspaceService.remove).toHaveBeenCalledExactlyOnceWith(workspace.id);
    expect(app.workspaceService.deleteWorktree).not.toHaveBeenCalled();
    expect(wrapper.find('.workspace-card').exists()).toBe(false);
    expect(wrapper.find('dialog[open]').exists()).toBe(false);
    expect(wrapper.text()).toContain('No workspaces');
    expect(router.currentRoute.value.name).toBe(RouteName.workspaceStarter);
  });
});
