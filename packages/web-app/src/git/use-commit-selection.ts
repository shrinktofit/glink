import { computed, reactive, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';
import { TreeSelection } from '../components/tree-selection.ts';

export function useCommitSelection(
  selected: Ref<string[]>, orderedKeys: MaybeRefOrGetter<readonly string[]>,
) {
  const state = reactive(new TreeSelection());
  const keys = computed(() => toValue(orderedKeys));

  watch(selected, (values) => {
    if (values.length === state.selectedKeys.size
      && values.every((key) => state.selectedKeys.has(key))) {
      return;
    }
    state.selectAll(values);
    state.current = values.at(-1);
    state.anchor = state.current;
  }, { immediate: true, flush: 'sync' });

  function publish() {
    const values = keys.value.filter((key) => state.selectedKeys.has(key));
    if (values.length !== selected.value.length
      || values.some((key, index) => key !== selected.value[index])) {
      selected.value = values;
    }
  }

  function select(key: string, event: MouseEvent | KeyboardEvent) {
    state.select(key, keys.value, {
      additive: event.ctrlKey || event.metaKey,
      range: event.shiftKey,
    });
    publish();
  }

  function openContext(key: string) {
    state.openContext(key);
    publish();
  }

  return { state, select, openContext };
}
