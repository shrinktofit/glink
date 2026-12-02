// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepositoryOverview } from '@glink/protocol/git';
import { appKey } from '../src/app-context.ts';
import GitRepositorySidebar from '../src/components/git/git-repository-sidebar.vue';
import { GitView } from '../src/components/git/git-navigation.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());

const repoPath = 'C:/temporary/main';
const repository: RepositoryOverview = {
  rootPath: repoPath,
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

function openSidebar(overview: RepositoryOverview | undefined, path = repoPath) {
  return mount(GitRepositorySidebar, {
    props: {
      modelValue: GitView.history,
      repoPath: path,
      overview,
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

function section(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('details').find((entry) =>
    entry.get('summary').text().startsWith(label))!;
}

async function setOpen(wrapper: VueWrapper, label: string, open: boolean) {
  const details = section(wrapper, label);
  (details.element as HTMLDetailsElement).open = open;
  await details.trigger('toggle');
  await flushPromises();
}

describe('Repository sidebar expansion remembered locally per worktree', () => {
  it('starts worktrees expanded and keeps other groups collapsed', () => {
    /// @case A worktree sidebar opens for the first time.
    /// @expect Worktrees is expanded; the other five groups and both remotes are collapsed.
    const wrapper = openSidebar(repository);
    expect(wrapper.findAll('details')).toHaveLength(8);
    expect(section(wrapper, 'Worktrees').attributes('open')).toBeDefined();
    expect(wrapper.findAll('details[open]')).toHaveLength(1);
  });

  it('remembers a manual worktree collapse after reopening the sidebar', async () => {
    /// @case The user collapses the worktree group that starts expanded.
    /// @expect A fresh store restores the manual collapse instead of forcing the default.
    const wrapper = openSidebar(repository);
    await setOpen(wrapper, 'Worktrees', false);
    wrapper.unmount();
    const restored = openSidebar(repository);
    expect(section(restored, 'Worktrees').attributes('open')).toBeUndefined();
  });

  it('resets the old worktree default once without losing other section preferences', async () => {
    /// @case Saved state from the previous release contains the erroneous collapsed default.
    /// @expect Reset only Worktrees once, retain all other sections, then remember manual changes.
    localStorage.setItem('glink.expansion-state.v1', JSON.stringify([{
      key: JSON.stringify(['repository-sidebar', repoPath]),
      state: {
        'worktrees': false,
        'branches': true,
        'remotes': false,
        'tags': true,
        'stashes': false,
        'submodules': false,
        'remote:origin': true,
      },
    }]));
    const wrapper = openSidebar(repository);
    expect(section(wrapper, 'Worktrees').attributes('open')).toBeDefined();
    for (const label of ['Branches', 'Tags', 'origin']) {
      expect(section(wrapper, label).attributes('open')).toBeDefined();
    }
    for (const label of [
      'Remotes',
      'Stashes',
      'Submodules',
      'upstream',
    ]) {
      expect(section(wrapper, label).attributes('open')).toBeUndefined();
    }
    await setOpen(wrapper, 'Worktrees', false);
    wrapper.unmount();
    const restored = openSidebar(repository);
    expect(section(restored, 'Worktrees').attributes('open')).toBeUndefined();
    expect(section(restored, 'Branches').attributes('open')).toBeDefined();
    expect(section(restored, 'origin').attributes('open')).toBeDefined();
  });

  it('restores groups and individual remotes after recreating the app store', async () => {
    /// @case The user expands groups and origin, then closes just the Remotes group.
    /// @expect A fresh store restores each preference, including origin under its closed parent.
    const wrapper = openSidebar(repository);
    for (const label of [
      'Worktrees',
      'Branches',
      'Remotes',
      'Tags',
      'Stashes',
      'Submodules',
    ]) {
      await setOpen(wrapper, label, true);
    }
    await setOpen(wrapper, 'origin', true);
    await setOpen(wrapper, 'Remotes', false);
    wrapper.unmount();
    const restored = openSidebar(repository);
    for (const label of [
      'Worktrees',
      'Branches',
      'Tags',
      'Stashes',
      'Submodules',
      'origin',
    ]) {
      expect(section(restored, label).attributes('open')).toBeDefined();
    }
    expect(section(restored, 'Remotes').attributes('open')).toBeUndefined();
    expect(section(restored, 'upstream').attributes('open')).toBeUndefined();
  });

  it('isolates worktrees and normalizes path separators', async () => {
    /// @case One worktree is expanded; another is opened; the first is reopened with backslashes.
    /// @expect The second keeps defaults and the first restores its own preferences.
    const first = openSidebar(repository);
    await setOpen(first, 'Branches', true);
    first.unmount();
    const second = openSidebar(repository, 'C:/temporary/other');
    expect(section(second, 'Branches').attributes('open')).toBeUndefined();
    second.unmount();
    const reopened = openSidebar(repository, 'C:\\temporary\\main\\');
    expect(section(reopened, 'Branches').attributes('open')).toBeDefined();
  });

  it('keeps preferences while filtering or waiting for repository metadata', async () => {
    /// @case A saved origin group is hidden by filtering or by a pending overview request.
    /// @expect Temporary absence must not erase the saved expansion state.
    const wrapper = openSidebar(repository);
    await setOpen(wrapper, 'Remotes', true);
    await setOpen(wrapper, 'origin', true);
    await wrapper.get('input').setValue('not-a-remote');
    expect(wrapper.findAll('.remote')).toHaveLength(0);
    await wrapper.get('input').setValue('');
    expect(section(wrapper, 'origin').attributes('open')).toBeDefined();
    wrapper.unmount();
    const loading = openSidebar(undefined);
    await flushPromises();
    await loading.setProps({ overview: repository });
    expect(section(loading, 'Remotes').attributes('open')).toBeDefined();
    expect(section(loading, 'origin').attributes('open')).toBeDefined();
  });

  it('drops removed remote preferences before a remote is added again', async () => {
    /// @case Origin is expanded, then removed from a completed overview and later added again.
    /// @expect Do not accumulate deleted remote IDs; the added remote starts collapsed.
    const wrapper = openSidebar(repository);
    await setOpen(wrapper, 'origin', true);
    await wrapper.setProps({
      overview: {
        ...repository,
        remotes: repository.remotes.filter((remote) => remote.name !== 'origin'),
      },
    });
    await flushPromises();
    wrapper.unmount();
    const restored = openSidebar(repository);
    expect(section(restored, 'origin').attributes('open')).toBeUndefined();
  });
});
