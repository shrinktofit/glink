// @vitest-environment happy-dom
import './setup-vuetify.ts';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { VProgressCircular } from 'vuetify/components/VProgressCircular';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommitMergeStatus, type CommitMergeResult } from '@glink/protocol/git';
import CommitMergeCheck from '../src/components/git/commit-merge-check.vue';

enableAutoUnmount(afterEach);
const confirmed: CommitMergeResult = {
  status: CommitMergeStatus.confirmed,
  head: 'a'.repeat(40),
  total: 2,
  uncovered: 0,
  pullRequests: [{
    id: '7',
    url: 'https://forge.invalid/owner/repo/pulls/7',
    mergeCommit: 'b'.repeat(40),
    baseBranch: 'main',
    retainingRefs: ['refs/remotes/origin/main'],
  }],
};

describe('Inline merge evidence in deletion confirmation', () => {
  it('updates asynchronously without requiring an extra confirmation step', async () => {
    /// @case A remote query is pending, then confirms two commits covered by a merged PR.
    /// @expect Show progress, then a linked PR and retained reference with the history caveat.
    const pending = Promise.withResolvers<CommitMergeResult>();
    const check = vi.fn(() => pending.promise);
    const wrapper = mount(CommitMergeCheck, { props: { check },
      global: { components: { VProgressCircular } } });
    expect(wrapper.text()).toContain('Checking merge records');
    pending.resolve(confirmed);
    await flushPromises();
    expect(wrapper.text()).toContain('Changes merged');
    expect(wrapper.get('a').attributes('href')).toBe(confirmed.pullRequests[0].url);
    expect(wrapper.text()).toContain('origin/main');
    expect(wrapper.attributes('title')).toContain('Original commit history');
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
  });

  it('accepts a specified PR and cancels outstanding reads when closed', async () => {
    /// @case The user supplies an old PR URL, then closes the dialog during its query.
    /// @expect Forward the input and abort the read without presenting a late result.
    const pending = Promise.withResolvers<CommitMergeResult>();
    const check = vi.fn().mockResolvedValueOnce({
      ...confirmed,
      status: CommitMergeStatus.unconfirmed,
      pullRequests: [],
      uncovered: 2,
    }).mockReturnValueOnce(pending.promise);
    const wrapper = mount(CommitMergeCheck, { props: { check },
      global: { components: { VProgressCircular } } });
    await flushPromises();
    await wrapper.get('[data-specify-pr]').trigger('click');
    await wrapper.get('input').setValue('https://forge.invalid/owner/repo/pulls/7');
    await wrapper.get('form').trigger('submit');
    const [input, signal] = check.mock.calls[1];
    expect(input.pullRequest).toBe('https://forge.invalid/owner/repo/pulls/7');
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    pending.resolve(confirmed);
    await flushPromises();
  });

  it('can retry after deletion interrupts a still-pending lookup', async () => {
    /// @case Deletion starts during a lookup, then fails and enables the confirmation again.
    /// @expect Cancel the old lookup and allow retry instead of leaving a permanent spinner.
    const pending = Promise.withResolvers<CommitMergeResult>();
    const check = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(confirmed);
    const wrapper = mount(CommitMergeCheck, { props: { check },
      global: { components: { VProgressCircular } } });
    await wrapper.setProps({ disabled: true });
    expect(check.mock.calls[0][1].aborted).toBe(true);
    await wrapper.setProps({ disabled: false });
    expect(wrapper.text()).not.toContain('Checking merge records');
    await wrapper.get('.merge-actions button').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Changes merged');
    pending.resolve(confirmed);
    await flushPromises();
  });
});
