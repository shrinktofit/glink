import { onMounted, onUnmounted, ref, watch } from 'vue';
import { CommitMergeReason, CommitMergeStatus, type CommitMergeResult } from '@glink/protocol/git';

export function useCommitMerge(
  check: (
    options: { pullRequest?: string; refresh?: boolean }, signal: AbortSignal,
    onUpdate: (result: CommitMergeResult) => void,
  ) => Promise<CommitMergeResult>,
  disabled: () => boolean | undefined,
  automatic: () => boolean = () => true,
) {
  const result = ref<CommitMergeResult>();
  const loading = ref(automatic());
  let controller: AbortController | undefined;

  async function query(options: { pullRequest?: string; refresh?: boolean } = {}) {
    controller?.abort();
    const request = new AbortController();
    controller = request;
    loading.value = true;
    result.value = undefined;
    try {
      const checked = await check(options, request.signal, (local) => {
        if (!request.signal.aborted) {
          result.value = local;
        }
      });
      if (!request.signal.aborted) {
        result.value = checked;
      }
    } catch (cause: unknown) {
      if (!request.signal.aborted) {
        result.value = result.value
          ? { ...result.value,
            reason: CommitMergeReason.requestFailed,
            detail: cause instanceof Error ? cause.message : String(cause) }
          : {
            status: CommitMergeStatus.unconfirmed,
            head: '',
            total: 0,
            uncovered: 0,
            pullRequests: [],
            reason: CommitMergeReason.requestFailed,
            detail: cause instanceof Error ? cause.message : String(cause),
          };
      }
    } finally {
      if (!request.signal.aborted) {
        loading.value = false;
      }
    }
  }

  watch(disabled, (value) => {
    if (value) {
      controller?.abort();
      loading.value = false;
    }
  });
  watch(automatic, (enabled) => {
    if (enabled && !disabled()) {
      void query();
    } else {
      controller?.abort();
      loading.value = false;
      result.value = undefined;
    }
  });
  onMounted(() => {
    if (automatic()) {
      void query();
    }
  });
  onUnmounted(() => controller?.abort());
  return { result, loading, query };
}
