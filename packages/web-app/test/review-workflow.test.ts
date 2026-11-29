// @vitest-environment happy-dom
import { createPinia } from 'pinia';
import { computed, defineComponent, ref, type PropType } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GitFileDiff from '../src/components/git/git-file-diff.vue';
import ReviewLauncher from '../src/components/review/review-launcher.vue';
import ReviewPanel from '../src/components/review/review-panel.vue';
import ReviewCommentDialog from '../src/components/review/review-comment-dialog.vue';
import { captureDiffSelection, DiffSide } from '../src/diff/diff-selection.ts';
import { provideReviewScope } from '../src/review/review-scope.ts';
import { useReviewStore } from '../src/review/review-store.ts';
import {
  ReviewComparison,
  ReviewScopeKind,
  type ReviewSource,
} from '../src/review/review-types.ts';

enableAutoUnmount(afterEach);

const sources: ReviewSource[] = ['alpha', 'beta'].map((projectName) => ({
  projectName,
  worktreePath: `C:/temporary/${projectName}`,
  path: `${projectName}.ts`,
  comparison: ReviewComparison.unstaged,
}));
const diff = { original: 'before();', modified: 'after();' };
const selection = captureDiffSelection(diff.original, diff.modified, DiffSide.modified, {
  startLineNumber: 1,
  startColumn: 1,
  endLineNumber: 1,
  endColumn: 9,
});

const Harness = defineComponent({
  components: {
    GitFileDiff,
    ReviewLauncher,
    ReviewPanel,
    ReviewCommentDialog,
  },
  props: { currentDiff: { type: Object as PropType<typeof diff>, default: () => ({ ...diff }) } },
  setup() {
    const file = ref(0);
    const review = provideReviewScope(computed(() => ({
      kind: ReviewScopeKind.workspace,
      id: 'ui-test',
      name: 'UI test',
    })), ({ source }) => {
      file.value = sources.findIndex((item) => item.path === source.path);
    });
    return { file, review, sources };
  },
  template: `
    <div>
      <review-launcher />
      <button data-next-file @click="file = 1 - file">Next file</button>
      <git-file-diff :path="sources[file].path" :diff="currentDiff" :review-source="sources[file]" />
      <review-panel v-if="review.activeScope && review.panelOpen" />
      <review-comment-dialog v-if="review.activeScope && review.current?.composer" />
    </div>
  `,
});

function openReview() {
  const pinia = createPinia();
  const wrapper = mount(Harness, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        DiffView: {
          name: 'DiffView',
          props: [
            'original',
            'modified',
            'commentable',
            'annotations',
            'focusRequest',
          ],
          emits: ['commentSelection', 'openAnnotation'],
          template: '<div data-diff-editor />',
        },
      },
    },
  });
  return { wrapper, review: useReviewStore(pinia) };
}

describe('Collecting and mock-delivering comments across file diffs', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('keeps the delivery sidebar closed when adding a code comment', async () => {
    /// @case Select code for a comment while the delivery sidebar is closed.
    /// @expect A focused dialog opens, saving closes it, and only the launcher opens the sidebar.
    const { wrapper } = openReview();
    await flushPromises();
    wrapper.getComponent({ name: 'DiffView' }).vm.$emit('commentSelection', selection);
    await flushPromises();
    expect(wrapper.find('[aria-label="Comment drafts panel"]').exists()).toBe(false);
    const dialog = wrapper.get('dialog');
    expect((dialog.element as HTMLDialogElement).open).toBe(true);
    const input = wrapper.get('[aria-label="Comment"]');
    expect(document.activeElement).toBe(input.element);
    await input.setValue('Comment saved from the dialog');
    await dialog.get('form').trigger('submit');
    expect(wrapper.find('dialog').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Comment drafts panel"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Comment drafts"]').trigger('click');
    expect(wrapper.get('[aria-label="Comment drafts panel"]').text())
      .toContain('Comment saved from the dialog');
  });

  it('cancels a new comment without opening the delivery sidebar', async () => {
    /// @case Write a comment in the floating dialog, then dismiss it with Escape's cancel event.
    /// @expect Discard that new comment, close the dialog, and leave the sidebar closed.
    const { wrapper } = openReview();
    await flushPromises();
    wrapper.getComponent({ name: 'DiffView' }).vm.$emit('commentSelection', selection);
    await flushPromises();
    await wrapper.get('[aria-label="Comment"]').setValue('Discard this question');
    await wrapper.get('dialog').trigger('cancel');
    expect(wrapper.find('dialog').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Comment drafts panel"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Comment drafts"]').trigger('click');
    expect(wrapper.text()).not.toContain('Discard this question');
    expect(wrapper.findAll('.comment-card')).toHaveLength(0);
  });

  it('edits from a gutter marker without opening the sidebar or saving on locate', async () => {
    /// @case Open a saved comment from its gutter marker, locate its quote, then cancel the edit.
    /// @expect Keep the floating editor open on locate and preserve the saved comment on cancel.
    const { wrapper } = openReview();
    await flushPromises();
    const diffView = wrapper.getComponent({ name: 'DiffView' });
    diffView.vm.$emit('commentSelection', selection);
    await flushPromises();
    await wrapper.get('[aria-label="Comment"]').setValue('Saved question');
    await wrapper.get('dialog form').trigger('submit');
    diffView.vm.$emit('openAnnotation', diffView.props('annotations')[0].id);
    await flushPromises();
    expect(wrapper.get('[aria-label="Comment"]').element)
      .toHaveProperty('value', 'Saved question');
    await wrapper.get('[aria-label="Comment"]').setValue('Unsaved edit');
    (wrapper.get('dialog [aria-label="Locate quoted code"]').element as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.get('[aria-label="Comment"]').element)
      .toHaveProperty('value', 'Unsaved edit');
    expect(wrapper.find('[aria-label="Comment drafts panel"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Cancel comment"]').trigger('click');
    await wrapper.get('[aria-label="Comment drafts"]').trigger('click');
    expect(wrapper.get('.comment-body').text()).toBe('Saved question');
  });

  it('collects comments across files and delivers only on request', async () => {
    /// @case Comment on two diffs, edit one, navigate to its code, then deliver the batch.
    /// @expect Preserve both quotes and log one batch when the delivery button is clicked.
    const log = vi.spyOn(console, 'log').mockReturnValue(undefined);
    const { wrapper, review } = openReview();
    await flushPromises();
    wrapper.getComponent({ name: 'DiffView' }).vm.$emit('commentSelection', selection);
    await flushPromises();
    await wrapper.get('[aria-label="Comment"]').setValue('First question');
    await wrapper.get('[aria-label="Comment"]').trigger('keydown', { key: 'Enter', ctrlKey: true });
    await wrapper.get('[data-next-file]').trigger('click');
    wrapper.getComponent({ name: 'DiffView' }).vm.$emit('commentSelection', selection);
    await flushPromises();
    await wrapper.get('[aria-label="Comment"]').setValue('Second question');
    await wrapper.get('[aria-label="Comment"]').trigger('keydown', { key: 'Enter', ctrlKey: true });
    expect(review.current?.comments.map((item) => item.quote.source.path))
      .toEqual(['alpha.ts', 'beta.ts']);
    expect(log).not.toHaveBeenCalled();
    await wrapper.get('[aria-label="Comment drafts"]').trigger('click');
    await wrapper.findAll('[aria-label="Edit comment"]')[0].trigger('click');
    expect(wrapper.find('dialog').exists()).toBe(true);
    expect(wrapper.find('[aria-label="Comment drafts panel"]').exists()).toBe(true);
    await wrapper.get('[aria-label="Comment"]').setValue('Updated first question');
    await wrapper.get('[aria-label="Comment"]').trigger('keydown', { key: 'Enter', ctrlKey: true });
    await wrapper.findAll('[aria-label="Locate quoted code"]')[0].trigger('click');
    await flushPromises();
    expect(wrapper.getComponent(GitFileDiff).props('path')).toBe('alpha.ts');
    expect(wrapper.getComponent({ name: 'DiffView' }).props('focusRequest').selection)
      .toEqual(selection);
    await wrapper.get('[aria-label="Summary"]').setValue('Please review both changes');
    await wrapper.get('[aria-label="Simulated target thread"]').setValue('demo-target');
    await wrapper.get('.delivery-actions button').trigger('click');
    expect(log).toHaveBeenCalledTimes(1);
    const batch = review.current!.lastBatch!;
    expect(batch.comments.map((item) => item.body))
      .toEqual(['Updated first question', 'Second question']);
    expect(batch.summary).toBe('Please review both changes');
    expect(batch.target.threadId).toBe('demo-target');
    expect(wrapper.text()).toContain('Simulated delivery: 2 comments');
    expect(review.count).toBe(0);
  });

  it('keeps snapshots and removes stale gutter markers after live code changes', async () => {
    /// @case A quoted file is refreshed with different text, then the user locates the old quote.
    /// @expect Preserve the snapshot, flag the change, and avoid highlighting different code.
    const { wrapper, review } = openReview();
    await flushPromises();
    wrapper.getComponent({ name: 'DiffView' }).vm.$emit('commentSelection', selection);
    await flushPromises();
    await wrapper.get('[aria-label="Comment"]').setValue('Question on old content');
    await wrapper.get('[aria-label="Comment"]').trigger('keydown', { key: 'Enter', ctrlKey: true });
    await wrapper.setProps({ currentDiff: { original: 'before();', modified: 'newer();' } });
    await wrapper.get('[aria-label="Comment drafts"]').trigger('click');
    await wrapper.get('[aria-label="Locate quoted code"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Quoted code has changed');
    expect(wrapper.getComponent({ name: 'DiffView' }).props('annotations')).toEqual([]);
    expect(wrapper.getComponent({ name: 'DiffView' }).props('focusRequest')).toBeUndefined();
    expect(review.current?.comments[0].quote.selection.modified.text).toBe('after();');
  });
});
