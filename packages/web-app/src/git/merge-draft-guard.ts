import { onBeforeUnmount, provide, ref, type InjectionKey } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { useI18n } from 'vue-i18n';

export const mergeDraftGuardKey: InjectionKey<ReturnType<typeof provideMergeDraftGuard>>
  = Symbol('mergeDraftGuard');

export function provideMergeDraftGuard() {
  const { t } = useI18n();
  const dirty = ref(false);
  const saving = ref(false);

  function confirmDiscard() {
    if (saving.value) {
      return false;
    }
    if (dirty.value && !window.confirm(t('mergeEditor.discardDraft'))) {
      return false;
    }
    dirty.value = false;
    return true;
  }

  const guard = { dirty, saving, confirmDiscard };
  provide(mergeDraftGuardKey, guard);
  onBeforeRouteLeave(confirmDiscard);
  onBeforeRouteUpdate(confirmDiscard);

  function beforeUnload(event: BeforeUnloadEvent) {
    if (dirty.value || saving.value) {
      event.preventDefault();
    }
  }

  window.addEventListener('beforeunload', beforeUnload);
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));
  return guard;
}
