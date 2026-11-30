// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CommitGraph from '../src/components/git/commit-graph.vue';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

async function openGraph(subjects: string[], links: Record<string, string>) {
  const service = new GitService();
  vi.spyOn(service, 'getCommitGraph').mockImplementation(() => Promise.resolve({
    commits: subjects.map((subject, index) => ({
      sha: String(index).padStart(40, '0'),
      subject,
      parents: [],
      author: 'Test',
      authoredAt: '2026-11-28T00:00:00Z',
    })),
  }));
  const lookup = vi.spyOn(service, 'getPullRequestLinks').mockResolvedValue({ links });
  const wrapper = mount(CommitGraph, {
    attachTo: document.body,
    global: {
      provide: { [gitRepoServiceKey as symbol]: new GitRepoService(service, 'C:/fixture') },
    },
  });
  await flushPromises();
  return { wrapper, lookup };
}

describe('Pull request suffix links in the commit graph', () => {
  it('preserves resolved links while refreshing their URLs', async () => {
    /// @case An existing graph and its PR links are revalidated in the background.
    /// @expect Keep the link mounted while pending and update its URL when the lookup completes.
    const { wrapper, lookup } = await openGraph(['Fix (#7)'], {
      7: 'https://host/repo/pull/7',
    });
    const link = wrapper.get('a').element;
    const response = Promise.withResolvers<{ links: Record<string, string> }>();
    lookup.mockReturnValueOnce(response.promise);
    try {
      await wrapper.setProps({ refreshKey: 1 });
      await flushPromises();
      expect(wrapper.get('a').element).toBe(link);
      expect(wrapper.get('a').attributes('href')).toBe('https://host/repo/pull/7');
    } finally {
      response.resolve({ links: { 7: 'https://new-host/repo/pull/7' } });
      await flushPromises();
    }
    expect(wrapper.get('a').element).toBe(link);
    expect(wrapper.get('a').attributes('href')).toBe('https://new-host/repo/pull/7');
  });

  it('links only the final positive number and batches distinct IDs', async () => {
    /// @case Titles include valid duplicates, an unresolved ID and invalid suffix forms.
    /// @expect Batch one lookup, link only resolved IDs and preserve the exact subject text.
    const subjects = [
      '修改 (#12)  ',
      'Another (#12)',
      '大编号 (#9007199254740993123)  ',
      'Unresolved (#13)',
      'Not final (#12) later',
      'Zero (#0)',
      'Leading zero (#01)',
      'Negative (#-1)',
      'Missing parentheses #12',
    ];
    const { wrapper, lookup } = await openGraph(subjects, {
      '12': 'https://host/owner/repo/pull/12',
      '9007199254740993123': 'https://host/owner/repo/pull/9007199254740993123',
    });
    expect(lookup.mock.calls).toEqual([
      ['C:/fixture', ['12', '9007199254740993123', '13'], expect.any(AbortSignal)],
    ]);
    const titles = wrapper.findAll('.commit-subject');
    expect(titles.map((title) => title.element.textContent)).toEqual(subjects);
    expect(wrapper.findAll('.commit-subject a')).toHaveLength(3);
    expect(titles[2].get('a').text()).toBe('#9007199254740993123');
    expect(titles[0].get('a').text()).toBe('#12');
    expect(titles[0].get('a').attributes()).toMatchObject({
      href: 'https://host/owner/repo/pull/12',
      target: '_blank',
      rel: 'noopener noreferrer',
    });
  });

  it('keeps link gestures separate from row selection and commit context menus', async () => {
    /// @case The user clicks, presses Enter or right-clicks the PR link.
    /// @expect Native anchor behavior remains available without selecting or opening the row.
    const { wrapper } = await openGraph(['Fix (#7)'], { 7: 'https://host/repo/pull/7' });
    const link = wrapper.get('a');
    await link.trigger('click');
    await link.trigger('keydown', { key: 'Enter' });
    await link.trigger('contextmenu');
    expect(wrapper.emitted('select')).toBeUndefined();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    await wrapper.get('tr').trigger('click');
    expect(wrapper.emitted('select')).toHaveLength(1);
  });

  it('leaves graphs with no qualifying suffix completely local', async () => {
    /// @case No title ends with a positive PR reference.
    /// @expect Do not perform a hosting lookup or create links.
    const { wrapper, lookup } = await openGraph(['Normal title', 'Fix (#0)'], {});
    expect(lookup).not.toHaveBeenCalled();
    expect(wrapper.find('a').exists()).toBe(false);
  });

  it('ignores an old lookup response after the graph is refreshed', async () => {
    /// @case A new graph arrives while its previous PR lookup is still pending.
    /// @expect Late old data cannot replace the new graph's links.
    let complete!: (value: { links: Record<string, string> }) => void;
    const pending = new Promise<{ links: Record<string, string> }>((fulfill) => {
      complete = fulfill;
    });
    const { wrapper, lookup } = await openGraph(['Fix (#7)'], {});
    lookup.mockReturnValueOnce(pending).mockResolvedValue({
      links: { 7: 'https://new/repo/pull/7' },
    });
    await wrapper.setProps({ refreshKey: 1 });
    await flushPromises();
    await wrapper.setProps({ refreshKey: 2 });
    await flushPromises();
    complete({ links: { 7: 'https://old/repo/pull/7' } });
    await flushPromises();
    expect(wrapper.get('a').attributes('href')).toBe('https://new/repo/pull/7');
  });
});
