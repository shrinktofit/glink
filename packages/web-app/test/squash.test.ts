// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GitOperationKind,
  GitOperationPause,
  type GitCommit,
  type GitOperationResult,
  type GitSquashPlan,
} from '@glink/protocol/git';
import CommitGraph from '../src/components/git/commit-graph.vue';
import CommitSquashDialog from '../src/components/git/commit-squash-dialog.vue';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const commits: GitCommit[] = [
  {
    sha: 'c'.repeat(40),
    parents: ['b'.repeat(40)],
    subject: 'Newer',
    author: 'Test',
    authoredAt: '',
  },
  {
    sha: 'b'.repeat(40),
    parents: ['a'.repeat(40)],
    subject: 'Older',
    author: 'Test',
    authoredAt: '',
  },
  {
    sha: 'a'.repeat(40),
    parents: [],
    subject: 'Base',
    author: 'Test',
    authoredAt: '',
  },
];

async function graph() {
  const repo = new GitRepoService(new GitService(), 'C:/fixture');
  vi.spyOn(repo, 'getCommitGraph').mockResolvedValue({ commits });
  const wrapper = mount(CommitGraph, {
    attachTo: document.body,
    props: { head: commits[0].sha, branch: 'main' },
    global: { provide: { [gitRepoServiceKey as symbol]: repo } },
  });
  await flushPromises();
  return wrapper;
}

describe('Squash entry in the commit graph', () => {
  it('offers squash only for multiple commits and passes the retained selection', async () => {
    /// @case Open a single commit menu, then select two commits and open their menu.
    /// @expect Offer only Squash N commits for the multiselection, without Into Parent.
    const wrapper = await graph();
    const rows = wrapper.findAll('tr');
    await rows[0].trigger('contextmenu');
    expect(wrapper.findAll('[role="menuitem"]').some((item) => item.text().includes('Squash')))
      .toBe(false);
    await rows[0].trigger('click');
    await rows[1].trigger('click', { ctrlKey: true });
    await rows[0].trigger('contextmenu');
    const squash = wrapper.findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Squash 2 commits…');
    expect(squash).toBeDefined();
    await squash!.trigger('click');
    expect(wrapper.emitted('squash')).toEqual([[commits.slice(0, 2)]]);
  });
});

describe('Squash confirmation and asynchronous execution', () => {
  function dialog(preparationError?: string) {
    const repo = new GitRepoService(new GitService(), 'C:/fixture');
    const plan: GitSquashPlan = {
      current: { head: commits[0].sha, branch: 'main' },
      fingerprint: 'reviewed',
      commits: [...commits.slice(0, 2)].reverse().map((commit) => ({
        sha: commit.sha,
        subject: commit.subject,
        message: commit.subject,
      })),
      following: 3,
      message: 'Older\n\nOlder details\n\nNewer',
    };
    const prepare = vi.spyOn(repo, 'prepareSquash').mockResolvedValue(plan);
    if (preparationError) {
      prepare.mockRejectedValue(new Error(preparationError));
    }
    const result: GitOperationResult = {
      status: {
        head: 'd'.repeat(40),
        staged: [],
        unstaged: [],
        indexFingerprint: 'new',
      },
    };
    const execute = vi.spyOn(repo, 'squashCommits').mockResolvedValue(result);
    const refresh = vi.fn<(result?: GitOperationResult) => Promise<void>>()
      .mockResolvedValue(undefined);
    const wrapper = mount(CommitSquashDialog, {
      attachTo: document.body,
      props: { commits: commits.slice(0, 2), branch: 'main', refresh },
      global: { provide: { [gitRepoServiceKey as symbol]: repo } },
    });
    return {
      wrapper,
      prepare,
      execute,
      refresh,
      result,
      plan,
    };
  }

  it('prefills the combined message, explains subsequent rewrites and creates no backup option',
    async () => {
      /// @case Open a squash dialog for a middle range without confirming it.
      /// @expect Show chronological commits and editable messages; do not start a rewrite.
      const { wrapper, execute } = dialog();
      await flushPromises();
      expect(wrapper.findAll('li').map((item) => item.text()))
        .toEqual(['bbbbbbbbOlder', 'ccccccccNewer']);
      expect(wrapper.text()).toContain('Another 3 subsequent commits will be rewritten.');
      expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('Older');
      expect(wrapper.get<HTMLTextAreaElement>('textarea').element.value)
        .toBe('Older details\n\nNewer');
      expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
      expect(execute).not.toHaveBeenCalled();
      await wrapper.findAll('button').find((button) => button.text() === 'Cancel')!
        .trigger('click');
      expect(wrapper.emitted('close')).toHaveLength(1);
      expect(execute).not.toHaveBeenCalled();
    });

  it('passes the edited message and waits for refreshed state before closing', async () => {
    /// @case Submit a custom message and keep the parent refresh pending after Git completes.
    /// @expect Execute once and keep all controls busy until the refreshed state is applied.
    const {
      wrapper,
      execute,
      refresh,
      result,
      plan,
    } = dialog();
    await flushPromises();
    await wrapper.get('input').setValue('Combined');
    await wrapper.get('textarea').setValue('Reviewed body');
    let finish!: () => void;
    refresh.mockImplementation(() => new Promise<void>((fulfill) => {
      finish = fulfill;
    }));
    const button = wrapper.get<HTMLButtonElement>('button.primary');
    await button.trigger('click');
    await flushPromises();
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0][0]).toEqual({
      commits: plan.commits.map((commit) => commit.sha),
      message: 'Combined\n\nReviewed body',
      expected: plan.current,
      fingerprint: plan.fingerprint,
    });
    expect(refresh).toHaveBeenCalledWith(result);
    expect(button.element.disabled).toBe(true);
    expect(wrapper.emitted('close')).toBeUndefined();
    await button.trigger('click');
    expect(execute).toHaveBeenCalledOnce();
    finish();
    await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('shows invalid selections without starting execution', async () => {
    /// @case Git rejects a selection that does not form a supported consecutive range.
    /// @expect Keep the dialog open with the reason and disable its squash command.
    const { wrapper, execute } = dialog('Select consecutive commits');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Select consecutive commits');
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it('hands a paused rebase to the parent instead of treating it as completed', async () => {
    /// @case Git returns a real rebase stop after execution began.
    /// @expect Deliver the actual operation state for the existing rebase UI and then close.
    const {
      wrapper,
      execute,
      result,
      refresh,
    } = dialog();
    await flushPromises();
    const paused: GitOperationResult = {
      status: {
        ...result.status,
        operation: {
          kind: GitOperationKind.rebase,
          pause: GitOperationPause.conflicts,
          fingerprint: 'paused',
          canContinue: false,
        },
      },
      error: 'Resolve conflict',
    };
    execute.mockResolvedValue(paused);
    await wrapper.get('button.primary').trigger('click');
    await flushPromises();
    expect(refresh).toHaveBeenCalledWith(paused);
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
