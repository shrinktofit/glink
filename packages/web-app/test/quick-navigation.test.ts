// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { shallowRef } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appKey } from '../src/app-context.ts';
import { RouteName } from '../src/router.ts';
import QuickNavigation from '../src/components/quick-navigation.vue';
import { useRecentEntriesStore } from '../src/ui-state/recent-entries-store.ts';

enableAutoUnmount(afterEach);
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-01T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function openNavigation() {
  const pinia = createPinia();
  const recents = useRecentEntriesStore(pinia);
  recents.recordWorkspace('alpha');
  recents.recordWorktree('C:/repos/engine');
  recents.recordWorkspace('beta');
  recents.recordWorktree('C:/worktrees/feature/engine');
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
  const app = {
    catalog: shallowRef({ workspaces: [
      {
        id: 'alpha',
        name: 'Alpha workspace',
        projectCount: 3,
        createdAt: '2026-11-01T00:00:00Z',
      },
      {
        id: 'beta',
        name: 'Beta workspace',
        projectCount: 1,
        createdAt: '2026-11-02T00:00:00Z',
      },
      {
        id: 'zulu',
        name: 'Zulu workspace',
        projectCount: 2,
        createdAt: '2026-11-04T00:00:00Z',
      },
      {
        id: 'aardvark',
        name: 'Aardvark workspace',
        projectCount: 0,
        createdAt: '2026-11-03T00:00:00Z',
      },
    ] }),
    refreshCatalog: vi.fn().mockResolvedValue(undefined),
  };
  const wrapper = mount(QuickNavigation, {
    attachTo: document.body,
    global: {
      plugins: [pinia, router],
      provide: { [appKey as symbol]: app },
      stubs: { transition: false },
    },
  });
  await flushPromises();
  return {
    wrapper,
    router,
    recents,
    app,
  };
}

async function press(
  key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body,
) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    composed: true,
    ...init,
  });
  target.dispatchEvent(event);
  await flushPromises();
  return event;
}

describe('Global repository and workspace quick navigation', () => {
  it('shows compact opening ages and labels creation-only dates honestly', async () => {
    /// @case A workspace was opened five minutes ago; another has only a creation timestamp.
    /// @expect Distinguish those dates in each row, retain the current marker and localize them.
    const { wrapper, router } = await openNavigation();
    await router.push({ name: RouteName.workspace, params: { name: 'Alpha workspace' } });
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-01T10:05:00Z'));
    await press('w');
    const alpha = wrapper.findAll('[role="option"]')
      .find((row) => row.text().includes('Alpha workspace'))!;
    const zulu = wrapper.findAll('[role="option"]')
      .find((row) => row.text().includes('Zulu workspace'))!;
    expect(alpha.get('time').text()).toBe('5m ago');
    expect(alpha.get('time').attributes('datetime')).toBe('2026-12-01T10:00:00.000Z');
    expect(alpha.get('.quick-navigation-current').text()).toBe('Current');
    expect(zulu.get('time').text()).toBe('Created 27d ago');
    wrapper.vm.$i18n.locale = 'zh-CN';
    await flushPromises();
    expect(alpha.get('time').text()).toBe('5分钟前');
    expect(zulu.get('time').text()).toBe('27天前创建');
  });

  it('updates ages without resetting the active keyboard selection', async () => {
    /// @case The panel stays open across a minute tick after the user selects its second row.
    /// @expect Refresh relative ages while preserving the active option and keyboard focus.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { wrapper } = await openNavigation();
    await press('w');
    const input = wrapper.get('[role="combobox"]');
    await press('ArrowDown', {}, input.element);
    expect(wrapper.findAll('[role="option"]')[1].attributes('aria-selected')).toBe('true');
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-01T10:05:00Z'));
    await vi.advanceTimersByTimeAsync(60_000);
    await flushPromises();
    expect(wrapper.findAll('[role="option"]')[1].get('time').text()).toBe('5m ago');
    expect(wrapper.findAll('[role="option"]')[1].attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(input.element);
  });

  it('refreshes the workspace catalog each time the panel opens', async () => {
    /// @case Another client creates a workspace while Glink remains on its current page.
    /// @expect Opening W fetches the latest catalog; reopening it discovers later changes too.
    const { wrapper, app } = await openNavigation();
    app.refreshCatalog.mockImplementationOnce(() => {
      app.catalog.value = { workspaces: [
        ...app.catalog.value.workspaces,
        {
          id: 'external',
          name: 'External workspace',
          projectCount: 1,
          createdAt: '2026-12-01T11:00:00Z',
        },
      ] };
      return Promise.resolve();
    });
    await press('w');
    expect(wrapper.findAll('.quick-navigation-entry-name').map((row) => row.text()))
      .toContain('External workspace');
    await press('Escape');
    app.refreshCatalog.mockImplementationOnce(() => {
      app.catalog.value = { workspaces: app.catalog.value.workspaces.map((entry) =>
        entry.id === 'external' ? { ...entry, name: 'Renamed externally' } : entry) };
      return Promise.resolve();
    });
    await press('w');
    const names = wrapper.findAll('.quick-navigation-entry-name').map((row) => row.text());
    expect(names).toContain('Renamed externally');
    expect(names).not.toContain('External workspace');
  });

  it('keeps search usable while refreshing and reports catalog failures', async () => {
    /// @case Opening W starts a slow catalog read, then the backend reports an error.
    /// @expect Existing entries and search remain usable, and the failed refresh is visible.
    const { wrapper, app } = await openNavigation();
    let fail!: (cause: Error) => void;
    app.refreshCatalog.mockImplementationOnce(() => new Promise((_fulfill, reject) => {
      fail = reject;
    }));
    await press('w');
    await wrapper.get('[role="combobox"]').setValue('Zulu');
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    expect(app.refreshCatalog).toHaveBeenCalledOnce();
    fail(new Error('Workspace catalog unavailable.'));
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('Workspace catalog unavailable.');
    expect(wrapper.get('[role="combobox"]').element).toBe(document.activeElement);
    expect(wrapper.get('[role="option"]').text()).toContain('Zulu workspace');
  });

  it('orders workspace creation and successful visits on the same timeline', async () => {
    /// @case A newly created workspace was never visited; an older workspace is opened later.
    /// @expect Creation promotes the new workspace, then a later visit promotes the old one.
    /// Metadata updates alone must not change this ordering.
    const { wrapper, app, recents } = await openNavigation();
    const recent = {
      id: 'newest',
      name: 'Newest workspace',
      projectCount: 0,
      createdAt: '2026-12-01T11:00:00Z',
    };
    app.catalog.value = { workspaces: [...app.catalog.value.workspaces, recent] };
    await press('w');
    expect(wrapper.findAll('.quick-navigation-entry-name').slice(0, 3).map((row) => row.text()))
      .toEqual(['Newest workspace', 'Beta workspace', 'Alpha workspace']);
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-01T12:00:00Z'));
    recents.recordWorkspace('alpha');
    await flushPromises();
    expect(wrapper.findAll('.quick-navigation-entry-name').slice(0, 3).map((row) => row.text()))
      .toEqual(['Alpha workspace', 'Newest workspace', 'Beta workspace']);
    app.catalog.value = { workspaces: app.catalog.value.workspaces.map((entry) => ({
      ...entry,
      updatedAt: '2026-12-01T13:00:00Z',
    })) };
    await flushPromises();
    expect(wrapper.findAll('.quick-navigation-entry-name').slice(0, 3).map((row) => row.text()))
      .toEqual(['Alpha workspace', 'Newest workspace', 'Beta workspace']);
  });

  it('does not report an obsolete workspace refresh in the repository panel', async () => {
    /// @case A workspace refresh is pending when the user switches from W to R.
    /// @expect A late workspace error cannot replace or pollute repository navigation.
    const { wrapper, app } = await openNavigation();
    let fail!: (cause: Error) => void;
    app.refreshCatalog.mockImplementationOnce(() => new Promise((_fulfill, reject) => {
      fail = reject;
    }));
    await press('w');
    await press('r');
    fail(new Error('Obsolete workspace request.'));
    await flushPromises();
    expect(wrapper.get('h2').text()).toBe('Recent repositories');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.findAll('[role="option"]')).toHaveLength(2);
  });

  it('lists recent repositories and all workspaces without recording visits', async () => {
    /// @case R and W open with mixed recent entries and workspaces that were never visited.
    /// @expect W orders known visits and creations newest first without recording a visit.
    const { wrapper, recents } = await openNavigation();
    const before = structuredClone(recents.entries);
    expect((await press('r')).defaultPrevented).toBe(true);
    expect(wrapper.get('[role="dialog"]').attributes('aria-modal')).toBe('true');
    expect(wrapper.get('h2').text()).toBe('Recent repositories');
    expect(wrapper.findAll('[role="option"]').map((row) => row.attributes('title')))
      .toEqual(['C:/worktrees/feature/engine', 'C:/repos/engine']);
    expect(document.activeElement).toBe(wrapper.get('[role="combobox"]').element);
    await press('Escape');
    await press('w');
    expect(wrapper.get('h2').text()).toBe('Workspaces');
    expect(wrapper.findAll('.quick-navigation-entry-name').map((row) => row.text())).toEqual([
      'Beta workspace',
      'Alpha workspace',
      'Zulu workspace',
      'Aardvark workspace',
    ]);
    expect(recents.entries).toEqual(before);
  });

  it('searches names and paths, selects with arrows, and opens the selected worktree', async () => {
    /// @case Two worktrees have the same basename; the user searches paths and navigates rows.
    /// @expect Search disambiguates them and Enter opens exactly the active worktree.
    const { wrapper, router } = await openNavigation();
    await press('r');
    const input = wrapper.get('[role="combobox"]');
    await input.setValue('FEATURE');
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    await input.setValue('engine');
    await press('ArrowUp', {}, input.element);
    expect(wrapper.findAll('[role="option"]')[1].attributes('aria-selected')).toBe('true');
    expect(input.attributes('aria-activedescendant')).toBe('quick-navigation-option-1');
    expect(wrapper.find('.v-overlay--active').exists()).toBe(true);
    expect((await press('Enter', {}, input.element)).defaultPrevented).toBe(true);
    await vi.waitFor(() =>
      expect(router.currentRoute.value.params.worktreePath).toBe('C:/repos/engine'));
    expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
  });

  it('uses current workspace names and opens a clicked workspace', async () => {
    /// @case A workspace is renamed without changing its ID, then its recent entry is clicked.
    /// @expect Show the current catalog name and route to that workspace.
    const {
      wrapper,
      router,
      recents,
      app,
    } = await openNavigation();
    recents.recordWorkspace('removed');
    app.catalog.value = { workspaces: [
      {
        id: 'alpha',
        name: 'Renamed workspace',
        projectCount: 3,
        createdAt: '2026-11-01T00:00:00Z',
      },
    ] };
    await press('w');
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    expect(wrapper.get('[role="option"]').text()).toContain('Renamed workspace');
    await wrapper.get('[role="option"]').trigger('click');
    await vi.waitFor(() =>
      expect(router.currentRoute.value.params.name).toBe('Renamed workspace'));
    expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
  });

  it('finds an unvisited workspace and marks the current workspace independently', async () => {
    /// @case Alpha is open but Beta is more recent; Zulu has never been opened.
    /// @expect Mark Alpha as current and let search and Enter navigate directly to Zulu.
    const { wrapper, router } = await openNavigation();
    await router.push({ name: RouteName.workspace, params: { name: 'Alpha workspace' } });
    await press('w');
    expect(wrapper.get('[aria-current="page"]').text()).toContain('Alpha workspace');
    expect(wrapper.findAll('[role="option"]')[0].text()).toContain('Beta workspace');
    const input = wrapper.get('[role="combobox"]');
    await input.setValue('Zulu');
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    await press('Enter', {}, input.element);
    await vi.waitFor(() => expect(router.currentRoute.value.params.name).toBe('Zulu workspace'));
  });

  it('lists every workspace without recent history and opens workspace management', async () => {
    /// @case The browser has no recent visits but Glink manages four workspaces.
    /// @expect W lists all four by creation time and provides a working management action.
    const { wrapper, recents, router } = await openNavigation();
    for (const entry of [...recents.entries]) {
      recents.remove(entry);
    }
    await press('w');
    expect(wrapper.findAll('.quick-navigation-entry-name').map((row) => row.text())).toEqual([
      'Zulu workspace',
      'Aardvark workspace',
      'Beta workspace',
      'Alpha workspace',
    ]);
    await wrapper.get('[aria-label="Manage workspaces…"]').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe(RouteName.workspaceStarter));
  });

  it('hands off repository opening to the shared path dialog', async () => {
    /// @case The user has no repository history and chooses Open another repository.
    /// @expect Finish closing navigation, validate the path and navigate without recording a visit.
    const { wrapper, recents, router } = await openNavigation();
    for (const entry of [...recents.entries]) {
      recents.remove(entry);
    }
    await press('r');
    expect(wrapper.findAll('[role="option"]')).toHaveLength(0);
    await wrapper.get('[aria-label="Open another repository…"]').trigger('click');
    expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
    await vi.waitFor(() => expect(wrapper.find('dialog[open]').exists()).toBe(true));
    expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
    const input = wrapper.get('dialog input');
    await input.setValue('relative/path');
    await wrapper.get('dialog form').trigger('submit');
    expect(wrapper.get('dialog [role="alert"]').text()).toBe('Enter an absolute worktree path.');
    await input.setValue(' C:\\repos\\another engine ');
    await wrapper.get('dialog form').trigger('submit');
    await vi.waitFor(() =>
      expect(router.currentRoute.value.params.worktreePath).toBe('C:/repos/another engine'));
    expect(recents.entries).toEqual([]);
    expect(wrapper.find('dialog[open]').exists()).toBe(false);
  });

  it('does not intercept text, modifiers, IME composition or repeated shortcuts', async () => {
    /// @case R/W occur in text controls, an editor, or as part of another keyboard action.
    /// @expect Do not intercept input or open a navigation panel.
    const { wrapper } = await openNavigation();
    for (const tag of ['input', 'textarea', 'select']) {
      const field = document.createElement(tag);
      document.body.append(field);
      try {
        expect((await press('r', {}, field)).defaultPrevented).toBe(false);
      } finally {
        field.remove();
      }
    }
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    editable.innerHTML = '<span>Editable text</span>';
    document.body.append(editable);
    try {
      expect((await press('r', {}, editable.firstElementChild!)).defaultPrevented).toBe(false);
    } finally {
      editable.remove();
    }
    const host = document.createElement('div');
    const shadowInput = document.createElement('input');
    host.attachShadow({ mode: 'open' }).append(shadowInput);
    document.body.append(host);
    try {
      expect((await press('w', {}, shadowInput)).defaultPrevented).toBe(false);
    } finally {
      host.remove();
    }
    const editor = document.createElement('div');
    editor.className = 'monaco-editor';
    editor.innerHTML = '<div>Code</div>';
    document.body.append(editor);
    try {
      expect((await press('w', {}, editor.firstElementChild!)).defaultPrevented).toBe(false);
    } finally {
      editor.remove();
    }
    for (const init of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { isComposing: true },
      { repeat: true },
    ]) {
      expect((await press('r', init)).defaultPrevented).toBe(false);
    }
    const handled = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    await flushPromises();
    expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
  });

  it('does not open over another modal dialog', async () => {
    /// @case A confirmation dialog already owns the page when R is pressed.
    /// @expect Keep the existing modal intact and leave the shortcut unhandled.
    const { wrapper } = await openNavigation();
    const modal = document.createElement('dialog');
    document.body.append(modal);
    modal.showModal();
    try {
      expect((await press('r')).defaultPrevented).toBe(false);
      expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
    } finally {
      modal.close();
      modal.remove();
    }
  });

  it('keeps focus changes inside the panel open and closes on window blur', async () => {
    /// @case Search loses focus to Close, then the whole application window loses focus.
    /// @expect Internal focus changes keep navigation open; window blur closes it.
    const { wrapper } = await openNavigation();
    await press('r');
    wrapper.get<HTMLButtonElement>('[aria-label="Close"]').element.focus();
    await flushPromises();
    expect(wrapper.find('.v-overlay--active').exists()).toBe(true);
    window.dispatchEvent(new Event('blur'));
    await flushPromises();
    expect(wrapper.find('.v-overlay--active').exists()).toBe(false);
  });

  it('shows empty search results without allowing Enter to open another entry', async () => {
    /// @case Search matches nothing and Enter is pressed.
    /// @expect Show an empty state and keep the current route unchanged.
    const { wrapper, router } = await openNavigation();
    await press('r');
    const input = wrapper.get('[role="combobox"]');
    await input.setValue('missing-project');
    expect(wrapper.text()).toContain('No matches');
    expect(wrapper.findAll('[role="option"]')).toHaveLength(0);
    await press('Enter', {}, input.element);
    expect(router.currentRoute.value.name).toBe(RouteName.starter);
  });

  it('releases global shortcuts when the application component is removed', async () => {
    /// @case The component owning the page-wide shortcut listeners is unmounted.
    /// @expect Subsequent R/W events are no longer intercepted.
    const { wrapper } = await openNavigation();
    wrapper.unmount();
    expect((await press('r')).defaultPrevented).toBe(false);
    expect((await press('w')).defaultPrevented).toBe(false);
  });
});
