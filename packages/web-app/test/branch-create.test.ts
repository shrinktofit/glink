// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitCheckoutPlan, GitCreateBranchResult } from '@glink/protocol/git';
import BranchCreateDialog from '../src/components/git/branch-create-dialog.vue';
import { GitRepoService, gitRepoServiceKey } from '../src/git/git-repo-service.ts';
import { GitService } from '../src/git/git-service.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const plan: GitCheckoutPlan = {
  target: 'b'.repeat(40),
  current: { head: 'a'.repeat(40), branch: 'main' },
};

async function openDialog() {
  const repo = new GitRepoService(new GitService(), 'C:/fixture');
  const prepare = vi.spyOn(repo, 'prepareCheckout').mockResolvedValue(plan);
  const create = vi.spyOn(repo, 'createBranch').mockResolvedValue({
    name: 'new/topic',
    checkout: { head: plan.target },
  });
  const wrapper = mount(BranchCreateDialog, {
    attachTo: document.body,
    props: { target: plan.target },
    global: { provide: { [gitRepoServiceKey as symbol]: repo } },
  });
  await wrapper.get('input:not([type])').setValue('new/topic');
  return { wrapper, prepare, create };
}

describe('Branch creation checks run only on submission', () => {
  it('does not check when the checkout checkbox changes', async () => {
    /// @case The user toggles checkout and edits the branch name before submitting.
    /// @expect No request is sent, no recheck button appears, and creation stays available.
    const { wrapper, prepare, create } = await openDialog();
    await wrapper.get('input[type="checkbox"]').setValue(true);
    await flushPromises();
    expect(prepare).not.toHaveBeenCalled();
    await wrapper.get('input[type="checkbox"]').setValue(false);
    await wrapper.get('input[type="checkbox"]').setValue(true);
    await wrapper.get('input:not([type])').setValue('new/edited');
    expect(prepare).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(wrapper.findAll('footer button').map((button) => button.text()))
      .toEqual(['Cancel', 'Create']);
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
  });

  it('keeps the form locked through checking and creation, then closes on success', async () => {
    /// @case Submission starts a slow checkout check followed by a slow create-and-checkout.
    /// @expect Keep the dialog open, block duplicate/cancel, and close only after success.
    const { wrapper, prepare, create } = await openDialog();
    const checked = Promise.withResolvers<GitCheckoutPlan>();
    const created = Promise.withResolvers<GitCreateBranchResult>();
    prepare.mockReturnValueOnce(checked.promise);
    create.mockReturnValueOnce(created.promise);
    await wrapper.get('input[type="checkbox"]').setValue(true);
    await wrapper.get('form').trigger('submit');
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.findAll('input, footer button')
      .every((entry) => (entry.element as HTMLInputElement).disabled)).toBe(true);
    const cancel = new Event('cancel', { cancelable: true });
    wrapper.get('dialog').element.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await wrapper.get('form').trigger('submit');
    expect(prepare).toHaveBeenCalledTimes(1);
    checked.resolve(plan);
    await flushPromises();
    expect(create).toHaveBeenCalledExactlyOnceWith({
      name: 'new/topic',
      target: plan.target,
      checkout: true,
      expected: plan.current,
      backupBranch: undefined,
    });
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(true);
    expect(wrapper.emitted('close')).toBeUndefined();
    created.resolve({ name: 'new/topic', checkout: { head: plan.target } });
    await flushPromises();
    expect(wrapper.emitted('created')).toHaveLength(1);
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('reports a check failure in place and checks again on the next Create click', async () => {
    /// @case The first submit cannot read checkout state; the user explicitly retries creation.
    /// @expect Keep the form, send no write on failure, and retry without a Recheck button.
    const { wrapper, prepare, create } = await openDialog();
    prepare.mockRejectedValueOnce(new Error('Repository unavailable'));
    await wrapper.get('input[type="checkbox"]').setValue(true);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Repository unavailable');
    expect(wrapper.get<HTMLInputElement>('input:not([type])').element.value).toBe('new/topic');
    expect(wrapper.get<HTMLButtonElement>('button.primary').element.disabled).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.emitted('changed')).toBeUndefined();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('requires explicit backup confirmation again if the detached HEAD changes', async () => {
    /// @case Creation discovers a backup requirement, then HEAD changes before confirmation.
    /// @expect Ask again for the new HEAD instead of applying consent for the old commit.
    const { wrapper, prepare, create } = await openDialog();
    const first = {
      target: plan.target,
      current: { head: 'c'.repeat(40) },
      backupBranch: 'backup-first',
    };
    const second = {
      target: plan.target,
      current: { head: 'd'.repeat(40) },
      backupBranch: 'backup-second',
    };
    prepare.mockResolvedValueOnce(first).mockResolvedValue(second);
    await wrapper.get('input[type="checkbox"]').setValue(true);
    expect(wrapper.findAll('input:not([type])')).toHaveLength(1);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.findAll<HTMLInputElement>('input:not([type])')[1].element.value)
      .toBe('backup-first');
    expect(create).not.toHaveBeenCalled();
    expect(wrapper.emitted('changed')).toBeUndefined();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.findAll<HTMLInputElement>('input:not([type])')[1].element.value)
      .toBe('backup-second');
    expect(create).not.toHaveBeenCalled();
    await wrapper.findAll('input:not([type])')[1].setValue('backup-confirmed');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(create).toHaveBeenCalledExactlyOnceWith({
      name: 'new/topic',
      target: plan.target,
      checkout: true,
      expected: second.current,
      backupBranch: 'backup-confirmed',
    });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('aborts an unfinished check on unmount without creating a branch', async () => {
    /// @case The owning view unmounts while submit-time preflight is pending.
    /// @expect Abort the read and ignore its late result, without sending a mutation.
    const { wrapper, prepare, create } = await openDialog();
    const checked = Promise.withResolvers<GitCheckoutPlan>();
    prepare.mockReturnValueOnce(checked.promise);
    await wrapper.get('input[type="checkbox"]').setValue(true);
    await wrapper.get('form').trigger('submit');
    const signal = prepare.mock.calls[0][1]!;
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    checked.resolve(plan);
    await flushPromises();
    expect(create).not.toHaveBeenCalled();
    expect(wrapper.emitted('created')).toBeUndefined();
  });
});
