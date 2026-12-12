// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { createPinia } from 'pinia';
import { shallowRef } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appKey } from '../src/app-context.ts';
import { RouteName } from '../src/router.ts';
import StarterPage from '../src/components/starter-page.vue';
import { useRecentEntriesStore } from '../src/ui-state/recent-entries-store.ts';

enableAutoUnmount(afterEach);

async function openStarter() {
  const pinia = createPinia();
  const recents = useRecentEntriesStore(pinia);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: RouteName.starter, component: { template: '<div />' } },
      { path: '/workspace', name: RouteName.workspaceStarter, component: { template: '<div />' } },
      { path: '/workspace/:name', name: RouteName.workspace, component: { template: '<div />' } },
      {
        path: '/worktree/:worktreePath',
        name: RouteName.worktree,
        component: { template: '<div />' },
      },
    ],
  });
  await router.push('/');
  const workspace = {
    id: 'alpha',
    name: 'Renamed workspace',
    projectCount: 4,
    createdAt: '2026-11-01T00:00:00Z',
  };
  const app = {
    catalog: shallowRef({ workspaces: [workspace] }),
    refreshCatalog: vi.fn().mockResolvedValue(undefined),
  };
  const wrapper = mount(StarterPage, {
    attachTo: document.body,
    global: { plugins: [pinia, router], provide: { [appKey as symbol]: app } },
  });
  await flushPromises();
  return {
    wrapper,
    recents,
    router,
    app,
  };
}

describe('Starter page navigation and recent-entry actions', () => {
  beforeEach(() => localStorage.clear());

  it('shows current workspace names and removes a recent entry without deleting it', async () => {
    /// @case Visit a renamed workspace and a worktree, then remove the workspace via its menu.
    /// @expect Show the catalog name and encoded route, removing only the browser-local record.
    const { wrapper, recents } = await openStarter();
    recents.recordWorkspace('alpha');
    recents.recordWorktree('C:/repos/project');
    await flushPromises();
    expect(wrapper.findAll('.recent-row')).toHaveLength(2);
    expect(wrapper.findAll('.item-name').map((item) => item.text()))
      .toEqual(['project', 'Renamed workspace']);
    expect(wrapper.findAll('.recent-open')[1].attributes('href'))
      .toBe('/workspace/Renamed%20workspace');
    await wrapper.get('[aria-label="Recent entry menu for Renamed workspace"]').trigger('click');
    await flushPromises();
    await wrapper.get('[role="menuitem"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.recent-row')).toHaveLength(1);
    expect(recents.entries).toHaveLength(1);
    expect(wrapper.text()).not.toContain('Renamed workspace');
  });

  it('validates paths without recording pending visits', async () => {
    /// @case Submit a relative path, then a Windows path with spaces and backslashes.
    /// @expect Refuse the relative path; normalize and encode the absolute route without a visit.
    const { wrapper, recents, router } = await openStarter();
    await wrapper.findAll('nav button')[0].trigger('click');
    const input = wrapper.get('dialog input');
    await input.setValue('relative/path');
    await wrapper.get('dialog form').trigger('submit');
    expect(wrapper.get('[role="alert"]').text())
      .toBe('Enter an absolute worktree path.');
    expect(router.currentRoute.value.name).toBe(RouteName.starter);
    await input.setValue(' C:\\repos\\my project ');
    await wrapper.get('dialog form').trigger('submit');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(RouteName.worktree);
    expect(router.currentRoute.value.params.worktreePath).toBe('C:/repos/my project');
    expect(recents.entries).toEqual([]);
    expect(wrapper.get('dialog').attributes('open')).toBeUndefined();
  });

  it('keeps navigation available with no recently opened entries', async () => {
    /// @case A new browser session has no history.
    /// @expect Both entry actions remain usable without requesting Git data.
    const { wrapper, app } = await openStarter();
    expect(wrapper.text()).toContain('No recent entries');
    expect(wrapper.get('nav a').attributes('href')).toBe('/workspace');
    expect(wrapper.findAll('nav button')).toHaveLength(1);
    expect(app.refreshCatalog).toHaveBeenCalledOnce();
  });
});
