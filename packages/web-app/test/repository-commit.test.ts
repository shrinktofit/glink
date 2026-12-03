// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitDiffType, type RepositoryOverview, type WorktreeStatus } from '@glink/protocol/git';
import { appKey } from '../src/app-context.ts';
import GitRepositoryView from '../src/components/git/git-repository-view.vue';
import GitCommitForm from '../src/components/git/git-commit-form.vue';
import { GitRepoService } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

async function openRepository(update: Partial<WorktreeStatus> = {}) {
  const repo = new GitRepoService(new GitService(), 'C:/temporary/commit-repo');
  const state: WorktreeStatus = {
    head: 'a'.repeat(40),
    branch: 'main',
    headMessage: 'Original summary\n\nOriginal description',
    indexFingerprint: 'index',
    staged: [{ path: 'file.txt', type: GitDiffType.modified }],
    unstaged: [],
    ...update,
  };
  const overview: RepositoryOverview = {
    rootPath: repo.repoPath,
    worktrees: [],
    branches: [],
    remotes: [],
    tags: [],
    stashes: [],
    submodules: [],
  };
  const readStatus = vi.spyOn(repo, 'getWorktreeStatus').mockResolvedValue(state);
  vi.spyOn(repo, 'getRepositoryOverview').mockResolvedValue(overview);
  const commit = vi.spyOn(repo, 'commit');
  const wrapper = mount(GitRepositoryView, {
    attachTo: document.body,
    props: { repo, canGoBack: false },
    global: {
      plugins: [createPinia()],
      provide: { [appKey as symbol]: {} },
      stubs: { GitHistoryView: true, GitChangeList: true, GitFileDiff: true },
    },
  });
  await flushPromises();
  await wrapper.findAll('.views button')[0].trigger('click');
  const form = wrapper.getComponent(GitCommitForm);

  async function openMenu() {
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
  }

  return {
    wrapper,
    form,
    state,
    readStatus,
    commit,
    openMenu,
  };
}

describe('Repository commit form uses the shared commit modes and append action', () => {
  it('appends without a message, then resets mode and retains the draft', async () => {
    /// @case Select Amend mode, type a draft and append the index without editing HEAD's message.
    /// @expect Send no draft, wait for success, then restore Commit mode and keep the draft.
    const {
      form,
      commit,
      readStatus,
      state,
      openMenu,
    } = await openRepository();
    expect(form.find('input[type="checkbox"]').exists()).toBe(false);
    await openMenu();
    await form.get('[role="menuitemradio"][aria-checked="false"]').trigger('click');
    expect(form.get('button[type="submit"]').text()).toBe('Amend');
    await form.get('input').setValue('Draft for later');
    await form.get('textarea').setValue('Keep this description');
    const pending = Promise.withResolvers<void>();
    commit.mockReturnValue(pending.promise);
    await openMenu();
    await form.get('[role="menuitem"]').trigger('click');
    await flushPromises();
    expect(commit).toHaveBeenCalledWith({ amend: true, noEdit: true });
    expect(form.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(true);
    readStatus.mockResolvedValue({ ...state, head: 'b'.repeat(40), staged: [] });
    pending.resolve();
    await flushPromises();
    expect(form.get('button[type="submit"]').text()).toBe('Commit');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('Draft for later');
    expect(form.get<HTMLTextAreaElement>('textarea').element.value)
      .toBe('Keep this description');
  });

  it('loads the previous message for amend and clears the submitted form', async () => {
    /// @case Without staged files, select Amend mode and edit the previous message.
    /// @expect Allow the amend, then restore Commit mode and clear the submitted text.
    const { form, commit, openMenu } = await openRepository({ staged: [] });
    commit.mockResolvedValue(undefined);
    await openMenu();
    await form.get('[role="menuitemradio"][aria-checked="false"]').trigger('click');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('Original summary');
    await form.get('input').setValue('Revised summary');
    await form.get('form').trigger('submit');
    await flushPromises();
    expect(commit).toHaveBeenCalledWith({
      message: 'Revised summary\n\nOriginal description',
      amend: true,
    });
    expect(form.get('button[type="submit"]').text()).toBe('Commit');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('');
    expect(form.get<HTMLTextAreaElement>('textarea').element.value).toBe('');
  });

  it('retains mode and draft when append fails', async () => {
    /// @case A commit hook rejects an append requested from Amend mode.
    /// @expect Show the error and keep the mode and draft for correction.
    const {
      wrapper,
      form,
      commit,
      openMenu,
    } = await openRepository();
    commit.mockRejectedValue(new Error('Commit hook rejected'));
    await openMenu();
    await form.get('[role="menuitemradio"][aria-checked="false"]').trigger('click');
    await form.get('input').setValue('Keep my draft');
    await openMenu();
    await form.get('[role="menuitem"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Commit hook rejected');
    expect(form.get('button[type="submit"]').text()).toBe('Amend');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('Keep my draft');
  });

  it.each([
    { staged: [] },
    { head: undefined, headMessage: undefined },
    { amendBlockedReason: 'Resolve conflicts first.' },
  ])('disables append when its required Git state is unavailable: %j', async (state) => {
    /// @case The repository has an empty index, no HEAD or an active amend blocker.
    /// @expect Disable append with a reason; the form draft must not make it executable.
    const { form, commit, openMenu } = await openRepository(state);
    await form.get('input').setValue('Not an append message');
    await openMenu();
    const append = form.get<HTMLButtonElement>('[role="menuitem"]');
    expect(append.element.disabled).toBe(true);
    expect(form.get('.append-reason').attributes('data-reason')).toBeTruthy();
    await append.trigger('click');
    expect(commit).not.toHaveBeenCalled();
  });
});
