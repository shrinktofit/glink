import { onScopeDispose, provide, watch, type ComputedRef, type InjectionKey } from 'vue';
import { reviewScopeKey, type ReviewQuote, type ReviewScope } from './review-types.js';
import { useReviewStore } from './review-store.js';

export const reviewScopeKeySymbol: InjectionKey<ComputedRef<ReviewScope>> = Symbol('Review scope');

export function provideReviewScope(
  scope: ComputedRef<ReviewScope>, navigate: (quote: ReviewQuote) => void,
) {
  const review = useReviewStore();
  provide(reviewScopeKeySymbol, scope);
  watch(scope, (value) => {
    review.activeScope = value;
  }, { immediate: true });
  watch(() => review.focusRequest, (request) => {
    if (request?.scopeKey === reviewScopeKey(scope.value)) {
      navigate(request.quote);
    }
  });
  onScopeDispose(() => {
    if (review.activeScope && reviewScopeKey(review.activeScope) === reviewScopeKey(scope.value)) {
      review.activeScope = undefined;
    }
  });
  return review;
}
