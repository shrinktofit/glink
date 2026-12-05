// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitRevisionKind, type GitReferenceOption } from '@glink/protocol/git';
import { BaselineRefState, type ProjectBaseline } from '@glink/protocol/workspace';
import WorkspaceBaselineEditor from '../src/components/workspace/workspace-baseline-editor.vue';
import WorkspaceProjectEditor from '../src/components/workspace/workspace-project-editor.vue';
import { WorkspaceService } from '../src/workspace/workspace-service.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const commit = 'a'.repeat(40);
const references: GitReferenceOption[] = [{
  kind: GitRevisionKind.branch,
  name: 'main',
  ref: 'refs/heads/main',
  commit,
  current: true,
}];

describe('Explicitly choosing no workspace baseline', () => {
  it('switches between no baseline, a branch and a concrete commit', async () => {
    /// @case A single-branch project starts without a baseline and then selects each type.
    /// @expect Represent no baseline explicitly; require a valid selection for the other types.
    const compare = vi.fn().mockResolvedValue({
      state: BaselineRefState.available,
      commit,
      aheadCount: 0,
      behindCount: 0,
    });
    const wrapper = mount(WorkspaceBaselineEditor, {
      props: {
        'modelValue': undefined,
        references,
        compare,
        'onUpdate:modelValue': (value: ProjectBaseline | undefined) =>
          wrapper.setProps({ modelValue: value }),
      },
    });
    const none = wrapper.findAll('option').find((option) => option.text() === 'No baseline');
    expect(none).toBeDefined();
    expect(wrapper.get<HTMLSelectElement>('select').element.selectedOptions[0].textContent)
      .toBe('No baseline');
    expect(wrapper.find('input').exists()).toBe(false);
    expect(wrapper.emitted('validity')?.at(-1)).toEqual([true]);
    expect(compare).not.toHaveBeenCalled();
    await wrapper.get('select').setValue(GitRevisionKind.branch);
    expect(wrapper.emitted('validity')?.at(-1)).toEqual([false]);
    await wrapper.get('.reference-trigger').trigger('click');
    await wrapper.get('[role="option"]').trigger('click');
    await flushPromises();
    expect(wrapper.props('modelValue')).toEqual({ commit, ref: 'refs/heads/main' });
    expect(wrapper.emitted('validity')?.at(-1)).toEqual([true]);
    await wrapper.get('select').setValue(none!.element.value);
    expect(wrapper.props('modelValue')).toBeUndefined();
    expect(wrapper.find('.reference-trigger').exists()).toBe(false);
    await wrapper.get('select').setValue(GitRevisionKind.commit);
    expect(wrapper.emitted('validity')?.at(-1)).toEqual([false]);
    await wrapper.get('input').setValue(commit);
    expect(wrapper.props('modelValue')).toEqual({ commit });
    expect(wrapper.emitted('validity')?.at(-1)).toEqual([true]);
  });

  it('keeps no baseline selected when an older reference check finishes', async () => {
    /// @case Clear the baseline while its initial live-reference check is still pending.
    /// @expect Cancel that check and never restore the reference or its update controls.
    const pending = Promise.withResolvers<{
      state: BaselineRefState.available;
      commit: string;
      aheadCount: number;
      behindCount: number;
    }>();
    const compare = vi.fn((_baseline: unknown, _signal: AbortSignal) => pending.promise);
    const wrapper = mount(WorkspaceBaselineEditor, {
      props: {
        'modelValue': { commit, ref: 'refs/heads/main' },
        references,
        compare,
        'onUpdate:modelValue': (value: ProjectBaseline | undefined) =>
          wrapper.setProps({ modelValue: value }),
      },
    });
    const none = wrapper.findAll('option').find((option) => option.text() === 'No baseline');
    expect(none).toBeDefined();
    await wrapper.get('select').setValue(none!.element.value);
    expect(compare.mock.calls[0][1].aborted).toBe(true);
    pending.resolve({
      state: BaselineRefState.available,
      commit: 'b'.repeat(40),
      aheadCount: 0,
      behindCount: 1,
    });
    await flushPromises();
    expect(wrapper.props('modelValue')).toBeUndefined();
    expect(wrapper.find('.baseline-action').exists()).toBe(false);
    expect(wrapper.emitted('validity')?.at(-1)).toEqual([true]);
  });

  it('saves no baseline without clearing the required project binding', async () => {
    /// @case A root-only project clears its baseline and saves from the project dialog.
    /// @expect Persist the absent baseline while leaving its main-branch association intact.
    const project = {
      id: 'project',
      name: 'Project',
      worktreePath: 'C:/temporary/project',
      enabled: true,
      settled: false,
      baseline: { commit, ref: 'refs/heads/main' },
      binding: { kind: GitRevisionKind.branch, revision: 'refs/heads/main' },
    };
    const workspace = {
      version: 3 as const,
      id: 'workspace',
      name: 'Workspace',
      createdAt: '',
      updatedAt: '',
      projects: [project],
      connections: [],
    };
    const service = new WorkspaceService('C:/temporary/home');
    vi.spyOn(service, 'references').mockResolvedValue(references);
    vi.spyOn(service, 'compareBaseline').mockResolvedValue({
      state: BaselineRefState.available,
      commit,
      aheadCount: 0,
      behindCount: 0,
    });
    const save = vi.spyOn(service, 'updateProject').mockResolvedValue(workspace);
    const wrapper = mount(WorkspaceProjectEditor, {
      attachTo: document.body,
      props: { workspace, project, service },
    });
    await flushPromises();
    const baseline = wrapper.getComponent(WorkspaceBaselineEditor);
    const none = baseline.findAll('option').find((option) => option.text() === 'No baseline');
    expect(none).toBeDefined();
    expect(wrapper.findAll('select')[0].findAll('option')
      .map((option) => option.text())).toEqual(['Branch', 'Tag', 'Commit']);
    await baseline.get('select').setValue(none!.element.value);
    expect(wrapper.get<HTMLButtonElement>('.primary').element.disabled).toBe(false);
    await wrapper.get('form').trigger('submit');
    expect(save).toHaveBeenCalledWith('workspace', 'project', {
      name: 'Project',
      baseline: undefined,
      settled: false,
      binding: project.binding,
      dependencyIds: [],
    });
  });
});
