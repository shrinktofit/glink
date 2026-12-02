// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitCommit } from '@glink/protocol/git';
import CommitGraph from '../src/components/git/commit-graph.vue';
import { GitService } from '../src/git/git-service.ts';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';

enableAutoUnmount(afterEach);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const hashes = Object.fromEntries([
  'A',
  'B',
  'C',
  'D',
  'E',
  'M',
  'N',
  'U',
  'V',
]
  .map((label) => [label, label.charCodeAt(0).toString(16).padStart(40, '0')]));
const parents: Record<string, string[]> = {
  N: ['M'],
  M: ['C', 'E'],
  V: ['U'],
  U: ['C'],
  E: ['D'],
  D: ['B'],
  C: ['B'],
  B: ['A'],
  A: [],
};
const commits: GitCommit[] = Object.entries(parents).map(([label, ancestors]) => ({
  sha: hashes[label],
  parents: ancestors.map((parent) => hashes[parent]),
  subject: `[${label}] Commit`,
  author: 'Test',
  authoredAt: '2026-11-27T00:00:00Z',
}));

async function openGraph(initialCommits = commits) {
  const service = new GitService();
  const history = vi.spyOn(service, 'getCommitGraph')
    .mockResolvedValue({ commits: initialCommits });
  const wrapper = mount(CommitGraph, {
    attachTo: document.body,
    props: {
      head: hashes.N,
      branch: 'main',
      references: [
        {
          name: 'main',
          ref: 'refs/heads/main',
          sha: hashes.N,
          current: true,
        },
        {
          name: 'merge-point',
          ref: 'refs/heads/merge-point',
          sha: hashes.M,
          current: false,
        },
        {
          name: 'unmerged-topic',
          ref: 'refs/heads/unmerged-topic',
          sha: hashes.V,
          current: false,
        },
      ],
    },
    global: {
      provide: { [gitRepoServiceKey as symbol]: new GitRepoService(service, 'C:/fixture') },
    },
  });
  await flushPromises();
  const row = (label: string) => wrapper.findAll('tr')
    .find((item) => item.get('.sha').attributes('title') === hashes[label])!;
  return { wrapper, row, history };
}

describe('Commit history background refresh', () => {
  it('selects arbitrary commits with Ctrl or Cmd and keeps the pair after refresh', async () => {
    /// @case Select two nonadjacent commits, refresh, then deselect and replace the pair.
    /// @expect Both rows remain selected; normal click restores single selection.
    const { wrapper, row } = await openGraph();
    await row('N').trigger('click');
    await row('A').trigger('click', { ctrlKey: true });
    expect(row('N').attributes('aria-selected')).toBe('true');
    expect(row('A').attributes('aria-selected')).toBe('true');
    await wrapper.setProps({ refreshKey: 1 });
    await flushPromises();
    expect(row('N').attributes('aria-selected')).toBe('true');
    expect(row('A').attributes('aria-selected')).toBe('true');
    await row('A').trigger('click', { metaKey: true });
    expect(row('A').attributes('aria-selected')).toBe('false');
    await row('B').trigger('click', { metaKey: true });
    expect(row('B').attributes('aria-selected')).toBe('true');
    await row('C').trigger('click');
    expect(wrapper.findAll('tr[aria-selected="true"]')).toHaveLength(1);
    expect(row('C').attributes('aria-selected')).toBe('true');
  });

  it('selects adjacent commits with Shift and retains a pair when right-clicked', async () => {
    /// @case Shift-select two adjacent rows and open the context menu on one of them.
    /// @expect Keep both selected so context actions do not destroy the comparison.
    const { wrapper, row } = await openGraph();
    await row('N').trigger('click');
    await row('M').trigger('click', { shiftKey: true });
    expect(wrapper.findAll('tr[aria-selected="true"]')).toHaveLength(2);
    await row('N').trigger('contextmenu');
    expect(wrapper.findAll('tr[aria-selected="true"]')).toHaveLength(2);
  });

  it('keeps rows, selection and scroll while applying a refreshed history', async () => {
    /// @case A loaded graph refreshes while an older commit is selected and focused.
    /// @expect Keep its DOM and reading position until the response updates the same rows in place.
    const { wrapper, row, history } = await openGraph();
    await row('A').trigger('click');
    const selected = row('A').element as HTMLElement;
    selected.focus();
    const list = wrapper.get<HTMLElement>('.history').element;
    list.scrollTop = 87;
    const response = Promise.withResolvers<{ commits: GitCommit[] }>();
    history.mockReturnValueOnce(response.promise);
    try {
      await wrapper.setProps({ refreshKey: 1 });
      expect(wrapper.get('.history').element).toBe(list);
      expect(row('A').element).toBe(selected);
      expect(row('A').attributes('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(selected);
      expect(list.scrollTop).toBe(87);
      expect(wrapper.find('[role="status"]').exists()).toBe(false);
    } finally {
      response.resolve({
        commits: commits.map((commit) => ({ ...commit, subject: `${commit.subject} updated` })),
      });
      await flushPromises();
    }
    expect(wrapper.get('.history').element).toBe(list);
    expect(row('A').element).toBe(selected);
    expect(row('A').text()).toContain('[A] Commit updated');
    expect(list.scrollTop).toBe(87);
  });

  it('keeps a confirmed empty result visible during refresh', async () => {
    /// @case A repository with no commits starts another history request.
    /// @expect Keep No commits, including while pending, rather than flashing the initial loader.
    const { wrapper, history } = await openGraph([]);
    const response = Promise.withResolvers<{ commits: GitCommit[] }>();
    history.mockReturnValueOnce(response.promise);
    try {
      await wrapper.setProps({ refreshKey: 1 });
      expect(wrapper.text()).toContain('No commits');
      expect(wrapper.find('[role="status"]').exists()).toBe(false);
    } finally {
      response.resolve({ commits: [] });
      await flushPromises();
    }
  });

  it('retains the last result on failure and accepts an authoritative empty result', async () => {
    /// @case A refresh fails, then a later successful request returns no commits.
    /// @expect Display the error alongside old rows; only the successful empty result clears them.
    const { wrapper, history } = await openGraph();
    const list = wrapper.get('.history').element;
    history.mockRejectedValueOnce(new Error('History unavailable'));
    await wrapper.setProps({ refreshKey: 1 });
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('History unavailable');
    expect(wrapper.get('.history').element).toBe(list);
    history.mockResolvedValueOnce({ commits: [] });
    await wrapper.setProps({ refreshKey: 2 });
    await flushPromises();
    expect(wrapper.find('tr').exists()).toBe(false);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('No commits');
  });
});

describe('HEAD position and complete ancestor history', () => {
  it('marks HEAD and includes both merge parents while dimming the unmerged branch', async () => {
    /// @case N follows a merge of C and E; U and V diverge from C without being merged.
    /// @expect HEAD is explicit, both parent histories are normal, and only U and V are dimmed.
    const { wrapper, row } = await openGraph();
    expect(row('N').attributes('aria-current')).toBe('true');
    expect(row('N').get('.head-marker').text()).toBe('HEAD');
    expect(row('N').get('.reference.current').text()).toBe('✓ main');
    for (const label of [
      'A',
      'B',
      'C',
      'D',
      'E',
      'M',
      'N',
    ]) {
      expect(row(label).classes(), label).not.toContain('unreachable');
    }
    for (const label of ['U', 'V']) {
      expect(row(label).classes(), label).toContain('unreachable');
    }
    await row('A').trigger('click');
    expect(row('A').attributes('aria-selected')).toBe('true');
    expect(row('N').attributes('aria-current')).toBe('true');
    expect(wrapper.findAll('.head-marker')).toHaveLength(1);
    expect(row('V').classes()).toContain('unreachable');
  });

  it('moves HEAD independently of selection without bolding coincident branch labels', async () => {
    /// @case HEAD detaches at M while the user keeps A selected and old branch metadata is present.
    /// @expect N becomes dim, D and E remain normal, and no branch label claims to be checked out.
    const { wrapper, row } = await openGraph();
    const nodeColor = row('V').get('circle').attributes('fill');
    await row('A').trigger('click');
    await wrapper.setProps({ head: hashes.M, branch: undefined });
    expect(row('M').attributes('aria-current')).toBe('true');
    expect(row('M').get('.head-marker').attributes('title')).toContain('detached');
    expect(row('A').attributes('aria-selected')).toBe('true');
    expect(row('N').classes()).toContain('unreachable');
    expect(row('N').attributes('aria-current')).toBeUndefined();
    expect(row('D').classes()).not.toContain('unreachable');
    expect(row('E').classes()).not.toContain('unreachable');
    expect(wrapper.find('.reference.current').exists()).toBe(false);
    expect(row('V').get('circle').attributes('fill')).toBe(nodeColor);
  });
});

describe('Copy commit SHA from its context menu', () => {
  it.each([40, 64])('copies the right-click target SHA in full (%i characters)', async (length) => {
    /// @case A is selected, then a different commit's context menu is used to copy its SHA.
    /// @expect Copy the full right-click target, close the menu, and perform no checkout.
    const { wrapper, row, history } = await openGraph();
    const sha = 'f'.repeat(length);
    history.mockResolvedValueOnce({
      commits: [{ ...commits[0], sha, parents: [] }],
    });
    await row('A').trigger('click');
    await wrapper.setProps({ refreshKey: 1 });
    await flushPromises();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await wrapper.get('tr').trigger('contextmenu');
    const copy = wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Copy commit SHA')!;
    expect(copy).toBeDefined();
    await copy.trigger('click');
    await flushPromises();
    expect(write).toHaveBeenCalledExactlyOnceWith(sha);
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(wrapper.emitted('checkout')).toBeUndefined();
  });

  it('keeps copy enabled when checkout is disabled', async () => {
    /// @case The current detached HEAD is right-clicked, making its checkout action a no-op.
    /// @expect Copy stays enabled; attaching HEAD to a branch enables checkout again.
    const { wrapper, row } = await openGraph();
    await wrapper.setProps({ branch: undefined, references: [] });
    await row('N').trigger('contextmenu');
    const items = wrapper.findAll('[role="menuitem"]');
    const copy = items.find((item) => item.text() === 'Copy commit SHA')!;
    expect(copy.attributes('disabled')).toBeUndefined();
    expect(items.find((item) => item.text() === 'Check out commit (detached HEAD)')!
      .attributes('disabled')).toBeDefined();
    await wrapper.setProps({ branch: 'main' });
    expect(wrapper.findAll('[role="menuitem"]')[0].attributes('disabled')).toBeUndefined();
  });

  it('closes immediately and silently handles clipboard rejection', async () => {
    /// @case Clipboard permission is denied after the user clicks Copy.
    /// @expect Dismiss the menu immediately and show no error or rejected event handler.
    const { wrapper, row } = await openGraph();
    let reject!: (error: Error) => void;
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    write.mockImplementationOnce(() => new Promise((_, fail) => {
      reject = fail;
    }));
    await row('V').trigger('contextmenu');
    const copy = wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Copy commit SHA')!;
    expect(copy).toBeDefined();
    await copy.trigger('click');
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    reject(new Error('Clipboard permission denied'));
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('copies on LAN HTTP origins where the Clipboard API is unavailable', async () => {
    /// @case The page has no navigator.clipboard, as on an insecure LAN HTTP origin.
    /// @expect Use the existing DOM copy behavior and remove its temporary textarea.
    const { wrapper, row } = await openGraph();
    vi.stubGlobal('navigator', {});
    const copyCommand = vi.fn(() => {
      expect((document.activeElement as HTMLTextAreaElement).value).toBe(hashes.V);
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copyCommand });
    try {
      await row('V').trigger('contextmenu');
      const copy = wrapper.findAll('[role="menuitem"]')
        .find((item) => item.text() === 'Copy commit SHA')!;
      expect(copy).toBeDefined();
      await copy.trigger('click');
      await flushPromises();
      expect(copyCommand).toHaveBeenCalledExactlyOnceWith('copy');
      expect(document.querySelector('textarea')).toBeNull();
    } finally {
      Reflect.deleteProperty(document, 'execCommand');
    }
  });
});

describe('Branch actions grouped by the right-clicked commit', () => {
  it('lists all local branches at the commit even when a tag label is right-clicked', async () => {
    /// @case Two local branches, a same-named tag and a remote branch share one commit.
    /// @expect Each local branch has its own submenu, and deletion identifies only that branch.
    const { wrapper, row } = await openGraph();
    await wrapper.setProps({ references: [
      {
        name: 'feature/a',
        ref: 'refs/heads/feature/a',
        sha: hashes.M,
        current: false,
      },
      {
        name: 'feature/b',
        ref: 'refs/heads/feature/b',
        sha: hashes.M,
        current: false,
      },
      {
        name: 'feature/a',
        ref: 'refs/tags/feature/a',
        sha: hashes.M,
        current: false,
      },
      {
        name: 'origin/main',
        ref: 'refs/remotes/origin/main',
        sha: hashes.M,
        current: false,
      },
      {
        name: 'elsewhere',
        ref: 'refs/heads/elsewhere',
        sha: hashes.N,
        current: false,
      },
    ] });
    await row('M').findAll('.reference')[2].trigger('contextmenu');
    await flushPromises();
    const branches = wrapper.findAll('button[aria-haspopup="menu"]');
    expect(branches.map((item) => item.text())).toEqual(['feature/a', 'feature/b']);
    await branches[1].trigger('click');
    await flushPromises();
    const submenu = wrapper.get('[role="menu"][aria-label="Actions for branch feature/b"]');
    await submenu.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Delete branch…')!.trigger('click');
    expect(wrapper.emitted('deleteBranch')).toEqual([['feature/b']]);
    expect(wrapper.emitted('checkout')).toBeUndefined();
    expect(wrapper.find('[aria-label="Commit actions"]').exists()).toBe(false);
  });

  it('keeps branch actions disabled while the repository is busy', async () => {
    /// @case Repository operations are disabled when the commit menu is opened.
    /// @expect Branch triggers cannot open a deletion submenu or emit a deletion action.
    const { wrapper, row } = await openGraph();
    await wrapper.setProps({ checkoutDisabled: true });
    await row('N').trigger('contextmenu');
    await flushPromises();
    const branch = wrapper.get('button[aria-haspopup="menu"]');
    expect(branch.attributes('disabled')).toBeDefined();
    await branch.trigger('click');
    expect(wrapper.emitted('deleteBranch')).toBeUndefined();
  });
});
