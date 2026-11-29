// @vitest-environment happy-dom
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureDiffSelection, DiffSide } from '../src/diff/diff-selection.ts';
import { useReviewStore } from '../src/review/review-store.ts';
import {
  ReviewComparison,
  ReviewScopeKind,
  type ReviewQuote,
  type ReviewScope,
} from '../src/review/review-types.ts';

const scope: ReviewScope = { kind: ReviewScopeKind.workspace, id: 'review', name: 'Review' };

function quote(projectName: string, comparison = ReviewComparison.unstaged): ReviewQuote {
  return {
    source: {
      worktreePath: `C:/temporary/${projectName}`,
      projectName,
      path: 'file.ts',
      comparison,
      head: 'previous-head',
    },
    selection: captureDiffSelection('before();', 'after();', DiffSide.modified, {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 9,
    }),
  };
}

describe('Browser-local batches of code review comments', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it('restores saved comments and unfinished input after a fresh app session', async () => {
    /// @case Write comments in two projects, leaving the second editor unfinished, then reload.
    /// @expect Both snapshots and typed fields survive locally without a delivery.
    const pinia = createPinia();
    const review = useReviewStore(pinia);
    review.activeScope = scope;
    const first = quote('alpha');
    review.beginComment(scope, first);
    review.setCommentBody(scope, 'First question');
    review.beginComment(scope, quote('beta', ReviewComparison.staged));
    review.setCommentBody(scope, 'Still typing');
    review.setSummary(scope, 'Please check the boundary');
    review.setTarget(scope, 'my-demo-thread');
    first.selection.text = 'caller changed its object';
    await nextTick();
    disposePinia(pinia);

    const restored = useReviewStore(createPinia());
    restored.activeScope = scope;
    expect(restored.current?.comments[0].body).toBe('First question');
    expect(restored.current?.comments[0].quote.selection.text).toBe('after();');
    expect(restored.current?.composer?.body).toBe('Still typing');
    expect(restored.current?.composer?.quote.source.projectName).toBe('beta');
    expect(restored.current?.summary).toBe('Please check the boundary');
    expect(restored.current?.targetThreadId).toBe('my-demo-thread');
    expect(restored.count).toBe(2);
  });

  it('isolates scopes and edits comments without duplicating them', () => {
    /// @case Edit a saved workspace comment, open another scope, then cancel the edit.
    /// @expect Scope changes preserve input; cancelling restores the saved comment once.
    const review = useReviewStore();
    review.activeScope = scope;
    review.beginComment(scope, quote('alpha'));
    review.setCommentBody(scope, 'Original question');
    review.finishComment(scope);
    const id = review.current!.comments[0].id;
    review.editComment(scope, id);
    review.setCommentBody(scope, 'Changed question');
    expect(review.count).toBe(1);
    review.activeScope = {
      kind: ReviewScopeKind.worktree,
      id: 'C:/temporary/alpha',
      name: 'alpha',
    };
    expect(review.count).toBe(0);
    review.activeScope = scope;
    expect(review.current?.composer?.body).toBe('Changed question');
    review.cancelComment(scope);
    expect(review.current?.comments.map((comment) => comment.body))
      .toEqual(['Original question']);
    review.removeComment(scope, id);
    expect(review.count).toBe(0);
  });

  it('logs one complete batch only on explicit delivery and retains it for reopening', async () => {
    /// @case Collect two comments, including an unfinished composer, and explicitly mock-deliver.
    /// @expect Log one complete batch, clear the draft, and keep a restorable copy.
    const log = vi.spyOn(console, 'log').mockReturnValue(undefined);
    const review = useReviewStore();
    review.activeScope = scope;
    review.beginComment(scope, quote('alpha'));
    review.setCommentBody(scope, 'Why this change?');
    review.finishComment(scope);
    review.beginComment(scope, quote('beta', ReviewComparison.staged));
    review.setCommentBody(scope, 'Check this too');
    review.setSummary(scope, 'Review together');
    review.setTarget(scope, 'target-thread');
    expect(log).not.toHaveBeenCalled();
    const batch = review.mockDeliver(scope)!;
    expect(log).toHaveBeenCalledExactlyOnceWith('[Glink] Mock review delivery', batch);
    expect(batch.target).toEqual({ connectionId: 'demo-t3', threadId: 'target-thread' });
    expect(batch.comments.map((comment) => comment.body)).toEqual([
      'Why this change?',
      'Check this too',
    ]);
    expect(batch.message).toContain('Review together');
    expect(batch.message).toContain('C:/temporary/beta');
    expect(batch.message).toContain('before();');
    expect(batch.message).toContain('after();');
    expect(review.count).toBe(0);
    expect(review.current?.summary).toBe('');
    await nextTick();
    const restored = useReviewStore(createPinia());
    restored.activeScope = scope;
    expect(restored.current?.lastBatch).toEqual(batch);
    restored.restoreLastBatch(scope);
    expect(restored.count).toBe(2);
    expect(restored.current?.summary).toBe('Review together');
  });

  it('keeps an emptied edit open instead of delivering the previous saved text', () => {
    /// @case Clear a saved comment while editing, then try to deliver the batch.
    /// @expect Leave the edit open and do not silently deliver the old comment body.
    const log = vi.spyOn(console, 'log').mockReturnValue(undefined);
    const review = useReviewStore();
    review.activeScope = scope;
    review.beginComment(scope, quote('alpha'));
    review.setCommentBody(scope, 'Previously saved');
    review.finishComment(scope);
    review.editComment(scope, review.current!.comments[0].id);
    review.setCommentBody(scope, '');
    expect(review.mockDeliver(scope)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    expect(review.current?.composer?.body).toBe('');
  });
});
