// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitDiffType, GitRevisionKind } from '@glink/protocol/git';
import type {
  WorkspaceCommitInput,
  WorkspaceCommitResult,
  WorkspaceDocument,
  WorkspaceProjectStatus,
} from '@glink/protocol/workspace';
import { appKey } from '../src/app-context.ts';
import WorkspacePage from '../src/components/workspace/workspace-page.vue';
import WorkspaceCommitForm from '../src/components/workspace/workspace-commit-form.vue';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());

function openWorkspace() {
  const baseline = 'a'.repeat(40);
  const document: WorkspaceDocument = {
    version: 3,
    id: 'workspace',
    name: 'Workspace',
    createdAt: '',
    updatedAt: '',
    projects: [{
      id: 'alpha',
      name: 'alpha',
      worktreePath: 'C:/temporary/alpha',
      enabled: true,
      settled: false,
      binding: { kind: GitRevisionKind.branch, revision: 'main' },
      baseline: { commit: baseline },
    }],
    connections: [],
  };
  const statuses: WorkspaceProjectStatus[] = [{
    projectId: 'alpha',
    head: 'b'.repeat(40),
    baselineCommit: baseline,
    headMessage: 'Original summary\n\nOriginal description',
    indexFingerprint: 'index',
    staged: [{ path: 'file.txt', type: GitDiffType.modified }],
    unstaged: [],
  }];
  const service = {
    get: vi.fn().mockResolvedValue(document),
    status: vi.fn().mockResolvedValue(statuses),
    history: vi.fn().mockResolvedValue({ commits: [], errors: [] }),
    commit: vi.fn<(id: string, input: WorkspaceCommitInput) => Promise<WorkspaceCommitResult>>(),
  };
  const wrapper = mount(WorkspacePage, {
    attachTo: window.document.body,
    props: { modelValue: document },
    global: {
      plugins: [createPinia()],
      provide: {
        [appKey as symbol]: {
          deletionVersion: ref(0),
          workspaceService: service,
          gitService: {},
        },
      },
      stubs: {
        WorkspaceOutline: true,
        WorkspaceProjectGraph: true,
        WorkspaceChangeList: true,
        WorkspaceCommitDetail: true,
        GitFileDiff: true,
      },
    },
  });
  return { wrapper, service, statuses };
}

describe('Workspace commit modes after successful and failed operations', () => {
  it('resets to commit mode after append while keeping the message draft', async () => {
    /// @case In amend mode, append a staged change while retaining an unrelated form draft.
    /// @expect Wait for success, then restore Commit mode without clearing or submitting the draft.
    const { wrapper, service, statuses } = openWorkspace();
    await flushPromises();
    const form = wrapper.getComponent(WorkspaceCommitForm);
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
    await form.get('[role="menuitemradio"][aria-checked="false"]').trigger('click');
    await form.get('input').setValue('Draft for later');
    await form.get('textarea').setValue('Keep this description');
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
    const pending = Promise.withResolvers<WorkspaceCommitResult>();
    service.commit.mockReturnValue(pending.promise);
    await form.get('[role="menuitem"]').trigger('click');
    await flushPromises();
    expect(form.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(true);
    expect(form.get('button[type="submit"]').text()).toBe('Committing…');
    expect(service.commit).toHaveBeenCalledWith('workspace', {
      projectIds: ['alpha'],
      amend: true,
      noEdit: true,
      expected: [{
        projectId: 'alpha',
        head: statuses[0].head,
        baselineCommit: statuses[0].baselineCommit,
        indexFingerprint: 'index',
      }],
    });
    pending.resolve({ committed: [{ projectId: 'alpha', sha: 'new-head' }], skipped: [] });
    await flushPromises();
    expect(form.get('button[type="submit"]').text()).toBe('Commit');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('Draft for later');
    expect(form.get<HTMLTextAreaElement>('textarea').element.value).toBe('Keep this description');
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
    expect(form.get('[role="menuitemradio"][aria-checked="true"]').text()).toBe('Commit mode');
  });

  it('resets the mode and clears the form after an ordinary amend succeeds', async () => {
    /// @case Edit the previous message in amend mode and submit successfully.
    /// @expect Return to Commit mode and clear the submitted message as before.
    const { wrapper, service } = openWorkspace();
    service.commit.mockResolvedValue({
      committed: [{ projectId: 'alpha', sha: 'new-head' }],
      skipped: [],
    });
    await flushPromises();
    const form = wrapper.getComponent(WorkspaceCommitForm);
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
    await form.get('[role="menuitemradio"][aria-checked="false"]').trigger('click');
    await form.get('input').setValue('Revised title');
    await form.get('form').trigger('submit');
    await flushPromises();
    expect(service.commit.mock.calls[0][1]).toMatchObject({
      message: 'Revised title\n\nOriginal description',
      amend: true,
    });
    expect(form.get('button[type="submit"]').text()).toBe('Commit');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('');
    expect(form.get<HTMLTextAreaElement>('textarea').element.value).toBe('');
  });

  it('preserves amend mode and its draft when append is rejected', async () => {
    /// @case A commit hook rejects the append operation.
    /// @expect Keep the chosen mode and draft so failure never looks like a completed submission.
    const { wrapper, service } = openWorkspace();
    service.commit.mockResolvedValue({
      committed: [],
      skipped: [],
      failed: { projectId: 'alpha', error: 'Commit hook rejected' },
    });
    await flushPromises();
    const form = wrapper.getComponent(WorkspaceCommitForm);
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
    await form.get('[role="menuitemradio"][aria-checked="false"]').trigger('click');
    await form.get('input').setValue('Do not lose this draft');
    await form.get('[aria-label="Commit options"]').trigger('click');
    await flushPromises();
    await form.get('[role="menuitem"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Commit hook rejected');
    expect(form.get('button[type="submit"]').text()).toBe('Amend');
    expect(form.get<HTMLInputElement>('input').element.value).toBe('Do not lose this draft');
  });
});
