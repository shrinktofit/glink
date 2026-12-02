<script setup lang="ts">
import { computed, inject, onUnmounted, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  GitCheckoutIssue,
  type GitCheckoutPlan,
  type GitCreateBranchResult,
} from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.ts';
import { GitCheckoutError } from '../../git/git-checkout-error.ts';
import GitActionDialog from './git-action-dialog.vue';

const props = defineProps<{ target: string }>();
const emit = defineEmits<{
  close: [];
  changed: [];
  created: [result: GitCreateBranchResult];
}>();
const { t } = useI18n();
const repo = inject(gitRepoServiceKey)!;
const id = useId();
const name = ref('');
const checkout = ref(false);
const backup = ref('');
const backupCreated = ref('');
const plan = ref<GitCheckoutPlan>();
const working = ref(false);
const error = ref('');
const lifecycle = new AbortController();
const canCreate = computed(() => !!name.value.trim() && !working.value
  && (!checkout.value || !plan.value?.backupBranch || !!backup.value.trim()));

watch(checkout, () => {
  plan.value = undefined;
  backup.value = '';
}, { flush: 'sync' });

async function create() {
  if (!canCreate.value) {
    return;
  }
  working.value = true;
  error.value = '';
  let creationAttempted = false;
  try {
    let prepared: GitCheckoutPlan | undefined;
    if (checkout.value) {
      prepared = await repo.prepareCheckout(props.target, lifecycle.signal);
      if (lifecycle.signal.aborted) {
        return;
      }
      if (prepared.backupBranch && (!plan.value
        || plan.value.current.head !== prepared.current.head
        || plan.value.current.branch !== prepared.current.branch)) {
        plan.value = prepared;
        backup.value = prepared.backupBranch;
        return;
      }
      if (!prepared.backupBranch) {
        plan.value = undefined;
        backup.value = '';
      }
    }
    creationAttempted = true;
    const result = await repo.createBranch({
      name: name.value,
      target: props.target,
      checkout: checkout.value,
      expected: prepared?.current,
      backupBranch: prepared?.backupBranch ? backup.value : undefined,
    });
    if (!lifecycle.signal.aborted) {
      emit('created', result);
      emit('close');
    }
  } catch (cause: unknown) {
    if (!lifecycle.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      if (cause instanceof GitCheckoutError) {
        backupCreated.value = cause.checkout.backupBranch ?? backupCreated.value;
        if (cause.checkout.issue === GitCheckoutIssue.stateChanged
          || cause.checkout.issue === GitCheckoutIssue.backupRequired) {
          plan.value = undefined;
        }
      }
    }
  } finally {
    if (!lifecycle.signal.aborted) {
      working.value = false;
      if (creationAttempted) {
        emit('changed');
      }
    }
  }
}

onUnmounted(() => lifecycle.abort());
</script>

<template>
  <git-action-dialog
    :title="t('historyActions.createTitle')"
    :working="working"
    @close="emit('close')"
  >
    <p class="muted">
      {{ t('historyActions.atCommit', { sha: target.slice(0, 8) }) }}
    </p>
    <form
      :id="`${id}-form`"
      @submit.prevent="create"
    >
      <div class="field">
        <label :for="`${id}-name`">{{ t('historyActions.branchName') }}</label>
        <input
          :id="`${id}-name`"
          v-model="name"
          autofocus
          autocomplete="off"
          spellcheck="false"
          :disabled="working"
          required
        >
      </div>
      <label class="checkbox">
        <input
          v-model="checkout"
          type="checkbox"
          :disabled="working"
        >
        {{ t('historyActions.checkoutCreated') }}
      </label>
      <div
        v-if="plan?.backupBranch"
        class="field"
      >
        <p class="warning">
          {{ t('checkout.backupWarning') }}
        </p>
        <label :for="`${id}-backup`">{{ t('checkout.backupName') }}</label>
        <input
          :id="`${id}-backup`"
          v-model="backup"
          :disabled="working"
          required
        >
      </div>
    </form>
    <p
      v-if="backupCreated"
      class="muted"
    >
      {{ t('historyActions.backupCreated', { branch: backupCreated }) }}
    </p>
    <p
      v-if="error"
      class="error"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <button
        type="submit"
        class="primary"
        :form="`${id}-form`"
        :disabled="!canCreate"
      >
        {{ working ? t('historyActions.working') : t('historyActions.create') }}
      </button>
    </template>
  </git-action-dialog>
</template>
