// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepositoryOverview } from '@glink/protocol/git';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';
import GitHistoryView from '../src/components/git/git-history-view.vue';
import { GitView } from '../src/components/git/git-navigation.ts';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService } from '../src/git/git-repo-service.ts';
import { appKey } from '../src/app-context.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const overview: RepositoryOverview = {
  rootPath: 'C:/temporary',
  worktrees: [],
  branches: [],
  tags: [],
  stashes: [],
  submodules: [],
  remotes: ['origin', 'upstream'].map((name) => ({
    name,
    fetchUrl: `https://example.invalid/${name}`,
    branches: [],
  })),
};

function openSidebar() {
  return mount(GitRepositorySidebar, {
    props: {
      modelValue: GitView.history,
      overview,
      repoPath: overview.rootPath,
      changeCount: 0,
      busy: false,
      canGoBack: false,
    },
    global: {
      plugins: [createPinia()],
      provide: { [appKey as symbol]: {} },
    },
  });
}

describe('Remote fetch menus', () => {
  it('fetches the remote whose summary was right-clicked', async () => {
    /// @case The origin remote summary is right-clicked.
    /// @expect Its Fetch action targets origin and dismisses the menu.
    const wrapper = openSidebar();
    await wrapper.findAll('summary').find((item) => item.text() === 'origin')!
      .trigger('contextmenu');
    const item = wrapper.findAll('[role="menuitem"]').find((entry) => entry.text() === 'Fetch');
    expect(item).toBeDefined();
    await item!.trigger('click');
    expect(wrapper.emitted('fetch')).toEqual([['origin']]);
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
  });

  it('offers Fetch All on the Remotes fold independently of the navigation filter', async () => {
    /// @case A filter hides every remote, then the Remotes fold is right-clicked.
    /// @expect Fetch All still requests all configured remotes, not the filtered set.
    const wrapper = openSidebar();
    await wrapper.get('input').setValue('not-a-remote');
    await wrapper.findAll('summary').find((item) => item.text().startsWith('Remotes'))!
      .trigger('contextmenu');
    const item = wrapper.findAll('[role="menuitem"]')
      .find((entry) => entry.text() === 'Fetch All');
    expect(item).toBeDefined();
    await item!.trigger('click');
    expect(wrapper.emitted('fetch')).toEqual([[]]);
  });
});

describe('Repository fetch lifecycle', () => {
  it.each([false, true])('refreshes refs after success or failure: %s', async (fails) => {
    /// @case A fetch is pending, and later either succeeds or fails after partial remote updates.
    /// @expect Duplicate fetch is disabled, the error is visible when needed, and refs refresh.
    const repo = new GitRepoService(new GitService(), overview.rootPath);
    const readOverview = vi.spyOn(repo, 'getRepositoryOverview').mockResolvedValue(overview);
    vi.spyOn(repo, 'getWorktreeStatus').mockResolvedValue({
      staged: [],
      unstaged: [],
      indexFingerprint: 'index',
    });
    let fulfill!: () => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((done, fail) => {
      fulfill = done;
      reject = fail;
    });
    const fetchRemote = vi.spyOn(repo, 'fetch').mockReturnValue(pending);
    const wrapper = mount(GitRepositoryView, {
      props: { repo, canGoBack: false },
      global: {
        plugins: [createPinia()],
        provide: { [appKey as symbol]: {} },
        stubs: {
          GitHistoryView: true,
          GitLocalChangesView: true,
          GitCheckoutDialog: true,
          BranchDeleteDialog: true,
        },
      },
    });
    await flushPromises();
    const sidebar = wrapper.getComponent(GitRepositorySidebar);
    const history = wrapper.getComponent(GitHistoryView);
    const historyKey = history.props('refreshKey')!;
    await sidebar.findAll('summary').find((item) => item.text() === 'origin')!
      .trigger('contextmenu');
    await sidebar.findAll('[role="menuitem"]').find((item) => item.text() === 'Fetch')!
      .trigger('click');
    await flushPromises();
    expect(fetchRemote).toHaveBeenCalledExactlyOnceWith('origin');
    await sidebar.findAll('summary').find((item) => item.text().startsWith('Remotes'))!
      .trigger('contextmenu');
    const all = sidebar.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Fetch All')!;
    expect(all.attributes('disabled')).toBeDefined();
    await all.trigger('click');
    expect(fetchRemote).toHaveBeenCalledTimes(1);
    if (fails) {
      reject(new Error('Fetch connection failed'));
    } else {
      fulfill();
    }
    await flushPromises();
    expect(readOverview).toHaveBeenCalledTimes(2);
    expect(history.props('refreshKey')).toBe(historyKey + 1);
    expect(sidebar.props('fetching')).toBe(false);
    if (fails) {
      expect(sidebar.get('[role="alert"]').text()).toContain('Fetch connection failed');
    }
  });
});
