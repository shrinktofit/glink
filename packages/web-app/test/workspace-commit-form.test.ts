// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPinia } from 'pinia';
import { GitDiffType, GitRevisionKind } from '@glink/protocol/git';
import type { WorkspaceDocument, WorkspaceProjectStatus } from '@glink/protocol/workspace';
import WorkspaceCommitForm from '../src/components/workspace/workspace-commit-form.vue';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());

const baseline = 'a'.repeat(40);
const head = 'b'.repeat(40);
const blocked = 'A dirty submodule pointer cannot be committed.';
const baselineBlocked = 'HEAD is at the baseline and cannot be amended.';
const workspace: WorkspaceDocument = {
  version: 3,
  id: 'workspace',
  name: 'Workspace',
  createdAt: '',
  updatedAt: '',
  projects: [
    'alpha',
    'beta',
    'gamma',
    'delta',
  ].map((id) => ({
    id,
    name: id,
    worktreePath: `C:/temporary/${id}`,
    enabled: true,
    settled: false,
    binding: { kind: GitRevisionKind.branch, revision: 'main' },
    baseline: { commit: baseline },
  })),
  connections: [],
};
const statuses: WorkspaceProjectStatus[] = workspace.projects.map((project) => ({
  projectId: project.id,
  head,
  baselineCommit: baseline,
  headMessage: 'Previous summary\n\nPrevious description',
  indexFingerprint: project.id,
  staged: project.id === 'gamma' ? [] : [{ path: 'file.txt', type: GitDiffType.modified }],
  unstaged: [],
  commitBlockedReason: project.id === 'delta' ? blocked : undefined,
  amendBlockedReason: project.id === 'beta' ? baselineBlocked : undefined,
}));

function openForm(selected = ['alpha']) {
  return mount(WorkspaceCommitForm, {
    attachTo: document.body,
    props: {
      workspace,
      statuses,
      selected,
      busy: false,
      loading: false,
    },
    global: { plugins: [createPinia()] },
  });
}

describe('Workspace commit follows Outline selection', () => {
  it('submits only the single selected project without the old persistent filter', async () => {
    /// @case An old persisted filter excludes alpha, but Outline now selects only alpha.
    /// @expect Submit alpha directly without a filter or confirmation dialog.
    localStorage.setItem(
      'glink.workspace-commit-filter.v1', JSON.stringify({ workspace: ['alpha'] }),
    );
    const wrapper = openForm();
    await wrapper.get('input').setValue('Update alpha');
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    expect(wrapper.get('button[type="submit"]').text()).toBe('Commit');
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')).toEqual([[['alpha'], 'Update alpha', false]]);
    expect(wrapper.find('dialog').exists()).toBe(false);
  });

  it('resets executable project checks on every confirmation', async () => {
    /// @case Four selected projects include two commit candidates, one clean, and one blocked.
    /// @expect Disable unavailable rows, show blockers, and reset checks on reopen.
    const wrapper = openForm([
      'alpha',
      'beta',
      'gamma',
      'delta',
    ]);
    await wrapper.get('input').setValue('Update selected projects');
    expect(wrapper.get('button[type="submit"]').text()).toBe('Commit (2)');
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')).toBeUndefined();
    const dialog = wrapper.get('dialog');
    const checks = dialog.findAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checks.map((entry) => [entry.element.checked, entry.element.disabled]))
      .toEqual([
        [true, false],
        [true, false],
        [false, true],
        [false, true],
      ]);
    expect(dialog.find(`[aria-label="${blocked}"]`).exists()).toBe(true);
    await checks[1].setValue(false);
    expect(dialog.get('button.primary').text()).toBe('Commit');
    await dialog.get('button[data-cancel]').trigger('click');
    await wrapper.get('form').trigger('submit');
    expect(wrapper.get('dialog').findAll<HTMLInputElement>('input[type="checkbox"]')
      .filter((entry) => entry.element.checked)).toHaveLength(2);
    await wrapper.get('dialog button.primary').trigger('click');
    expect(wrapper.emitted('submit')).toEqual([
      [['alpha', 'beta'], 'Update selected projects', false],
    ]);
    await wrapper.setProps({ busy: true });
    expect(wrapper.get<HTMLButtonElement>('dialog button.primary').element.disabled).toBe(true);
    const cancel = new Event('cancel', { cancelable: true });
    wrapper.get('dialog').element.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await wrapper.setProps({ busy: false, error: 'Commit failed' });
    expect(wrapper.get('dialog [role="alert"]').text()).toBe('Commit failed');
  });

  it('supports message-only amend and never silently switches back to commit', async () => {
    /// @case A single project has no staged files; amend is selected, then Outline scope changes.
    /// @expect Allow message-only amend and retain the mode when the new scope blocks it.
    const wrapper = openForm();
    await wrapper.setProps({ statuses: statuses.map((status) => ({ ...status, staged: [] })) });
    await wrapper.get('[aria-label="Commit mode"]').trigger('click');
    await flushPromises();
    await wrapper.findAll('[role="menuitemradio"]')
      .find((entry) => entry.text() === 'Amend')!.trigger('click');
    await wrapper.get('input').setValue('Revised summary');
    expect(wrapper.get('button[type="submit"]').text()).toBe('Amend');
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')).toEqual([
      [['alpha'], 'Revised summary\n\nPrevious description', true],
    ]);
    await wrapper.setProps({ selected: ['alpha', 'beta'] });
    expect(wrapper.get('button[type="submit"]').text()).toBe('Amend');
    expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(true);
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')).toHaveLength(1);
  });

  it('disables the amend menu item with its per-project baseline reason', async () => {
    /// @case Outline selects one project whose HEAD may not be amended across its baseline.
    /// @expect Keep Commit available and disable Amend with the existing reason.
    const wrapper = openForm(['beta']);
    await wrapper.get('input').setValue('Commit normally');
    expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(false);
    await wrapper.get('[aria-label="Commit mode"]').trigger('click');
    await flushPromises();
    const amend = wrapper.findAll<HTMLButtonElement>('[role="menuitemradio"]')
      .find((entry) => entry.text() === 'Amend')!;
    expect(amend.element.disabled).toBe(true);
    expect(wrapper.find(`[data-reason="${baselineBlocked}"]`).exists()).toBe(true);
  });

  it('submits checked projects and excludes completed ones from retries', async () => {
    /// @case One project is unchecked; later a batch partially succeeds before failing.
    /// @expect Respect the filter and never include a completed project in the retry.
    const wrapper = openForm(['alpha', 'beta']);
    await wrapper.get('input').setValue('Batch change');
    await wrapper.get('form').trigger('submit');
    await wrapper.get('dialog').findAll('input')[1].setValue(false);
    await wrapper.get('dialog button.primary').trigger('click');
    expect(wrapper.emitted('submit')![0]).toEqual([['alpha'], 'Batch change', false]);
    await wrapper.get('dialog button[data-cancel]').trigger('click');
    await wrapper.get('form').trigger('submit');
    await wrapper.get('dialog button.primary').trigger('click');
    await wrapper.setProps({
      result: {
        committed: [{ projectId: 'alpha', sha: 'new-head' }],
        skipped: [],
        failed: { projectId: 'beta', error: 'Commit hook rejected' },
      },
    });
    expect(wrapper.get('dialog [role="alert"]').text()).toBe('beta: Commit hook rejected');
    expect(wrapper.get('dialog').findAll<HTMLInputElement>('input')[0].element.disabled).toBe(true);
    await wrapper.get('dialog button.primary').trigger('click');
    expect(wrapper.emitted('submit')![2]).toEqual([['beta'], 'Batch change', false]);
  });
});
