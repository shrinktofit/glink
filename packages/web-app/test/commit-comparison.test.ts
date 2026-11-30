// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { createPinia } from 'pinia';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VTab, VTabs } from 'vuetify/components/VTabs';
import { GitDiffType, type GitCommitDetail } from '@glink/protocol/git';
import GitHistoryView from '../src/components/git/git-history-view.vue';
import CommitDetailView from '../src/components/git/commit-detail-view.vue';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';
import { ReviewComparison, sameReviewSource } from '../src/review/review-types.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const newer = 'a'.repeat(40);
const middle = 'b'.repeat(40);
const older = 'c'.repeat(40);
const commits = [newer, middle, older].map((sha, index, hashes) => ({
  sha,
  parents: hashes[index + 1] ? [hashes[index + 1]] : [],
  author: 'Fixture',
  authoredAt: '2026-11-30T00:00:00Z',
  subject: `Commit ${index}`,
}));

function detail(sha: string, path: string): GitCommitDetail {
  return {
    ...commits.find((commit) => commit.sha === sha)!,
    authorEmail: 'fixture@example.invalid',
    message: `Commit ${sha}`,
    files: [{ path, type: GitDiffType.modified }],
  };
}

function dependencies() {
  const repo = new GitRepoService(new GitService(), 'C:/temporary/repo');
  const readGraph = vi.spyOn(repo, 'getCommitGraph').mockResolvedValue({ commits });
  const readDetail = vi.spyOn(repo, 'getCommitDetail')
    .mockImplementation((sha, _signal, base) => Promise.resolve(
      detail(sha, base ? 'range.txt' : 'single.txt'),
    ));
  const readDiff = vi.spyOn(repo, 'getCommitDiff').mockResolvedValue({
    original: 'old tree',
    modified: 'new tree',
  });
  const global = {
    plugins: [createPinia()],
    components: { VTab, VTabs },
    provide: { [gitRepoServiceKey as symbol]: repo },
    stubs: {
      DiffView: {
        props: ['original', 'modified'],
        template: '<pre data-diff>{{ original }} → {{ modified }}</pre>',
      },
    },
  };
  return {
    readGraph,
    readDetail,
    readDiff,
    global,
  };
}

describe('Two-commit Changes panel', () => {
  it('keeps an explicitly opened comparison outside the graph loading limit', async () => {
    /// @case A saved comparison refers to a base older than the graph's loaded prefix.
    /// @expect Keep the requested snapshots instead of replacing them with the first graph row.
    const { global, readGraph, readDetail } = dependencies();
    readGraph.mockResolvedValue({ commits: commits.slice(0, 1) });
    const wrapper = mount(GitHistoryView, {
      props: {
        modelValue: [newer, older],
        refreshKey: 0,
        references: [],
        worktrees: [],
        checkoutDisabled: false,
      },
      global,
    });
    await flushPromises();
    expect(wrapper.get('[aria-label="Compare commits"]').text()).toContain('cccccccc');
    expect(readDetail).toHaveBeenLastCalledWith(newer, expect.any(AbortSignal), older);
  });

  it('compares the lower commit to the upper commit regardless of click order', async () => {
    /// @case Select the oldest row first, then Ctrl-select the newest row.
    /// @expect List and load the direct older-to-newer diff, then restore single-commit changes.
    const { global, readDetail, readDiff } = dependencies();
    const wrapper = mount(GitHistoryView, {
      props: {
        refreshKey: 0,
        references: [],
        worktrees: [],
        checkoutDisabled: false,
      },
      global,
    });
    await flushPromises();
    const rows = wrapper.findAll('tr');
    await rows[2].trigger('click');
    await rows[0].trigger('click', { ctrlKey: true });
    await flushPromises();
    expect(readDetail).toHaveBeenLastCalledWith(newer, expect.any(AbortSignal), older);
    expect(readDiff).toHaveBeenLastCalledWith(newer, 'range.txt', expect.any(AbortSignal), older);
    expect(wrapper.get('[aria-label="Compare commits"]').text()).toContain('cccccccc');
    expect(wrapper.get('[data-diff]').text()).toBe('old tree → new tree');
    await rows[1].trigger('click', { ctrlKey: true });
    await flushPromises();
    expect(wrapper.text()).toContain('Select one commit, or two commits to compare.');
    expect(wrapper.find('.commit-changes').exists()).toBe(false);
    await rows[1].trigger('click', { ctrlKey: true });
    await flushPromises();
    expect(wrapper.find('[aria-label="Compare commits"]').exists()).toBe(true);
    await rows[1].trigger('click');
    await flushPromises();
    expect(wrapper.find('[aria-label="Compare commits"]').exists()).toBe(false);
    expect(readDetail).toHaveBeenLastCalledWith(middle, expect.any(AbortSignal), undefined);
    expect(readDiff).toHaveBeenLastCalledWith(
      middle, 'single.txt', expect.any(AbortSignal), undefined,
    );
  });

  it('does not apply a stale comparison when only the base commit changes', async () => {
    /// @case A slow older-to-newer response arrives after middle-to-newer has already loaded.
    /// @expect Abort the first read and preserve the newer comparison's file list and blobs.
    const { global, readDetail, readDiff } = dependencies();
    const pending = Promise.withResolvers<GitCommitDetail>();
    readDetail.mockReturnValueOnce(pending.promise);
    const wrapper = mount(CommitDetailView, { props: { sha: newer, baseSha: older }, global });
    const firstSignal = readDetail.mock.calls[0][1]!;
    await wrapper.setProps({ baseSha: middle });
    await flushPromises();
    expect(firstSignal.aborted).toBe(true);
    pending.resolve(detail(newer, 'stale.txt'));
    await flushPromises();
    expect(wrapper.find('[title="stale.txt"]').exists()).toBe(false);
    expect(wrapper.find('[title="range.txt"]').exists()).toBe(true);
    expect(readDiff).toHaveBeenLastCalledWith(newer, 'range.txt', expect.any(AbortSignal), middle);
  });

  it('keeps review sources distinct for different comparison bases', () => {
    /// @case The same target and file are reviewed against two different base snapshots.
    /// @expect Their comments are separate and cannot be shown on the wrong comparison.
    const source = {
      worktreePath: 'C:/temporary/repo',
      projectName: 'Fixture',
      path: 'range.txt',
      comparison: ReviewComparison.commit,
      commit: newer,
      baseCommit: older,
    };
    expect(sameReviewSource(source, { ...source, baseCommit: middle })).toBe(false);
    expect(sameReviewSource(source, { ...source })).toBe(true);
  });
});
