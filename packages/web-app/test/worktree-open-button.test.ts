// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { defineComponent } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteName } from '../src/router.ts';
import WorktreeOpenButton from '../src/components/worktree-open-button.vue';
import ShellOpenDialog from '../src/components/shell-open-dialog.vue';
import { useShellStore } from '../src/shell/shell-store.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const directory = 'C:/current repo & 空间';
const Harness = defineComponent({
  components: { WorktreeOpenButton, ShellOpenDialog },
  setup() {
    return { shell: useShellStore() };
  },
  template: `<worktree-open-button />
    <shell-open-dialog v-if="shell.failedDirectories.length" />`,
});

async function openHeader() {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(
    Response.json(url === '/api/shell' ? { fileManagerName: 'Finder' } : {}),
  ));
  const router = createRouter({ history: createMemoryHistory(),
    routes: [
      { path: '/worktree/:worktreePath',
        name: RouteName.worktree,
        component: { template: '<main />' } },
      { path: '/workspace/:name',
        name: RouteName.workspace,
        component: { template: '<main />' } },
    ] });
  await router.push({ name: RouteName.worktree, params: { worktreePath: directory } });
  const wrapper = mount(Harness, { attachTo: document.body,
    global: { plugins: [createPinia(), router] } });
  await flushPromises();
  return { wrapper, router, fetch };
}

describe('Repository header Open in split button', () => {
  it('opens the current directory in VS Code from the primary action', async () => {
    /// @case A worktree with spaces and non-ASCII text is open in repository browsing.
    /// @expect The main button uses the shared editor operation and retains the current route.
    const { wrapper, router, fetch } = await openHeader();
    await wrapper.get('button.open-primary').trigger('click');
    await flushPromises();
    expect(fetch).toHaveBeenLastCalledWith('/api/shell/vscode/open', expect.objectContaining({
      body: JSON.stringify({ directories: [directory] }),
    }));
    expect(router.currentRoute.value.params.worktreePath).toBe(directory);
    expect(wrapper.find('dialog').exists()).toBe(false);
  });

  it('uses the host file manager label and opens the directory from its menu', async () => {
    /// @case The host reports Finder even though the browser may run on another OS.
    /// @expect Show Finder and open the exact worktree directory without navigating elsewhere.
    const { wrapper, router, fetch } = await openHeader();
    await wrapper.get('button.open-options').trigger('click');
    expect(wrapper.findAll('[role="menuitem"]').map((item) => item.text()))
      .toEqual(['VS Code', 'Finder']);
    await wrapper.findAll('[role="menuitem"]').find((item) => item.text() === 'Finder')!
      .trigger('click');
    await flushPromises();
    expect(fetch).toHaveBeenLastCalledWith('/api/shell/file-manager/open',
      expect.objectContaining({ body: JSON.stringify({ directory }) }));
    expect(wrapper.get('button.open-options').attributes('aria-expanded')).toBe('false');
    expect(router.currentRoute.value.params.worktreePath).toBe(directory);
  });

  it('tracks worktree navigation and disappears outside repository browsing', async () => {
    /// @case The user switches worktrees while the menu is open, then visits a workspace.
    /// @expect Close the old menu, open the new worktree, and omit this action on workspace pages.
    const { wrapper, router, fetch } = await openHeader();
    await wrapper.get('button.open-options').trigger('click');
    const next = 'C:/another repo';
    await router.push({ name: RouteName.worktree, params: { worktreePath: next } });
    await flushPromises();
    expect(wrapper.get('button.open-options').attributes('aria-expanded')).toBe('false');
    await wrapper.get('button.open-primary').trigger('click');
    await flushPromises();
    expect(fetch).toHaveBeenLastCalledWith('/api/shell/vscode/open', expect.objectContaining({
      body: JSON.stringify({ directories: [next] }),
    }));
    await router.push({ name: RouteName.workspace, params: { name: 'Workspace' } });
    await flushPromises();
    expect(wrapper.find('.worktree-open').exists()).toBe(false);
  });

  it('retries file-manager failures without displaying editor configuration fields', async () => {
    /// @case Opening the worktree directory fails and the user retries.
    /// @expect Retain the requested folder and show the actual error without a VS Code path input.
    const { wrapper, fetch } = await openHeader();
    fetch.mockResolvedValueOnce(Response.json({ error: 'Access denied' }, { status: 500 }));
    await wrapper.get('button.open-options').trigger('click');
    await wrapper.findAll('[role="menuitem"]').find((item) => item.text() === 'Finder')!
      .trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Access denied');
    expect(wrapper.get('dialog h2').text()).toBe('Open in Finder');
    expect(wrapper.find('dialog input').exists()).toBe(false);
    await wrapper.get('dialog form').trigger('submit');
    await flushPromises();
    expect(fetch).toHaveBeenLastCalledWith('/api/shell/file-manager/open',
      expect.objectContaining({ body: JSON.stringify({ directory }) }));
    expect(wrapper.find('dialog').exists()).toBe(false);
  });
});
