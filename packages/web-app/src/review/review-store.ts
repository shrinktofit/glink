import { computed, ref, shallowRef } from 'vue';
import { useStorage } from '@vueuse/core';
import { defineStore } from 'pinia';
import { z } from 'zod';
import {
  reviewDraftSchema,
  reviewQuoteSchema,
  reviewScopeKey,
  type ReviewBatch,
  type ReviewDraft,
  type ReviewQuote,
  type ReviewScope,
} from './review-types.js';
import { formatReviewMessage } from './review-message.js';

function newReviewId() {
  // getRandomValues also works over plain HTTP on a LAN, unlike randomUUID.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const useReviewStore = defineStore('review-drafts', () => {
  const storageError = ref('');
  const drafts = useStorage<ReviewDraft[]>('glink.review-drafts.v1', [], undefined, {
    shallow: true,
    deep: false,
    writeDefaults: false,
    listenToStorageChanges: false,
    serializer: {
      read: (raw) => z.array(reviewDraftSchema).parse(JSON.parse(raw)),
      write: JSON.stringify,
    },
    onError: (error: unknown) => {
      storageError.value = String(error);
    },
  });
  const activeScope = shallowRef<ReviewScope>();
  const panelOpen = ref(false);
  const focusRequest = shallowRef<{ id: string; scopeKey: string; quote: ReviewQuote }>();
  const quoteChanges = ref<Record<string, boolean>>({});
  const current = computed(() => activeScope.value
    ? drafts.value.find((draft) =>
      reviewScopeKey(draft.scope) === reviewScopeKey(activeScope.value!))
    : undefined);
  const count = computed(() => (current.value?.comments.length ?? 0)
    + (current.value?.composer && !current.value.composer.commentId
      && current.value.composer.body.trim()
      ? 1
      : 0));

  function update(scope: ReviewScope, change: (draft: ReviewDraft) => ReviewDraft) {
    const key = reviewScopeKey(scope);
    const previous = drafts.value.find((draft) => reviewScopeKey(draft.scope) === key) ?? {
      scope: { ...scope },
      summary: '',
      targetThreadId: 'demo-thread',
      comments: [],
    };
    const next = change(previous);
    drafts.value = [...drafts.value.filter((draft) => reviewScopeKey(draft.scope) !== key), next];
  }

  function finishComment(scope: ReviewScope) {
    update(scope, (draft) => {
      const composer = draft.composer;
      if (!composer?.body.trim()) {
        return draft;
      }
      const comment = {
        id: composer.commentId ?? newReviewId(),
        body: composer.body.trim(),
        quote: composer.quote,
        createdAt: draft.comments.find((item) => item.id === composer.commentId)?.createdAt
          ?? new Date().toISOString(),
      };
      return {
        ...draft,
        composer: undefined,
        comments: composer.commentId
          ? draft.comments.map((item) => item.id === composer.commentId ? comment : item)
          : [...draft.comments, comment],
      };
    });
  }

  function beginComment(scope: ReviewScope, quote: ReviewQuote) {
    finishComment(scope);
    update(scope, (draft) => ({
      ...draft,
      scope: { ...scope },
      composer: { quote: reviewQuoteSchema.parse(quote), body: '' },
    }));
  }

  function editComment(scope: ReviewScope, id: string) {
    finishComment(scope);
    update(scope, (draft) => {
      const comment = draft.comments.find((item) => item.id === id)!;
      return { ...draft, composer: { quote: comment.quote, body: comment.body, commentId: id } };
    });
  }

  function setCommentBody(scope: ReviewScope, body: string) {
    update(scope, (draft) => ({ ...draft, composer: { ...draft.composer!, body } }));
  }

  function cancelComment(scope: ReviewScope) {
    update(scope, (draft) => ({ ...draft, composer: undefined }));
  }

  function removeComment(scope: ReviewScope, id: string) {
    update(scope, (draft) => ({
      ...draft,
      comments: draft.comments.filter((item) => item.id !== id),
      composer: draft.composer?.commentId === id ? undefined : draft.composer,
    }));
  }

  function setSummary(scope: ReviewScope, summary: string) {
    update(scope, (draft) => ({ ...draft, summary }));
  }

  function setTarget(scope: ReviewScope, targetThreadId: string) {
    update(scope, (draft) => ({ ...draft, targetThreadId }));
  }

  function focusQuote(scope: ReviewScope, quote: ReviewQuote) {
    focusRequest.value = { id: newReviewId(), scopeKey: reviewScopeKey(scope), quote };
  }

  function mockDeliver(scope: ReviewScope): ReviewBatch | undefined {
    finishComment(scope);
    const draft = drafts.value.find((item) =>
      reviewScopeKey(item.scope) === reviewScopeKey(scope))!;
    if (draft.composer || !draft.comments.length || !draft.targetThreadId.trim()) {
      return;
    }
    const batch: ReviewBatch = JSON.parse(JSON.stringify({
      id: newReviewId(),
      createdAt: new Date().toISOString(),
      scope: draft.scope,
      target: { connectionId: 'demo-t3', threadId: draft.targetThreadId.trim() },
      summary: draft.summary,
      comments: draft.comments,
      message: formatReviewMessage(draft.scope, draft.summary, draft.comments),
    }));
    console.log('[Glink] Mock review delivery', batch);
    update(scope, (item) => ({
      ...item,
      summary: '',
      comments: [],
      composer: undefined,
      lastBatch: batch,
    }));
    return batch;
  }

  function restoreLastBatch(scope: ReviewScope) {
    update(scope, (draft) => ({
      ...draft,
      summary: draft.lastBatch!.summary,
      comments: draft.lastBatch!.comments,
      targetThreadId: draft.lastBatch!.target.threadId,
      composer: undefined,
    }));
  }

  return {
    drafts,
    activeScope,
    panelOpen,
    current,
    count,
    storageError,
    focusRequest,
    quoteChanges,
    beginComment,
    editComment,
    setCommentBody,
    finishComment,
    cancelComment,
    removeComment,
    setSummary,
    setTarget,
    focusQuote,
    mockDeliver,
    restoreLastBatch,
  };
});
