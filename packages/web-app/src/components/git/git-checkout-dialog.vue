<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { inject, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import {
  GitCheckoutIssue,
  type GitCheckoutInput,
  type GitCheckoutPlan,
  type GitCheckoutResult,
} from '@glink/protocol/git';
import { gitRepoServiceKey } from '../../git/git-repo-service.js';
import { GitCheckoutError } from '../../git/git-checkout-error.js';

const { t } = useI18n();

// The caller supplies the checkout action; protection and backup UI are shared by all targets.
const props = defineProps<{
  target: string;
  execute: (input: GitCheckoutInput) => Promise<GitCheckoutResult>;
  branch?: string;
}>();
const emit = defineEmits<{ close: []; changed: []; checkedOut: [result: GitCheckoutResult] }>();
const repo = inject(gitRepoServiceKey)!;
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const plan = ref<GitCheckoutPlan>();
const branchName = ref('');
const branchError = ref('');
const error = ref('');
const backupCreated = ref<string>();
const loading = ref(false);
const working = ref(false);
let controller: AbortController | undefined;
const lifecycle = new AbortController();

watch(() => !!plan.value?.backupBranch || !!error.value || !!branchError.value, (needsInput) => {
  if (needsInput) {
    dialog.value!.showModal();
  }
}, { flush: 'post' });

async function prepare() {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  loading.value = true;
  error.value = '';
  branchError.value = '';
  plan.value = undefined;
  try {
    const prepared = await repo.prepareCheckout(props.target, request.signal);
    if (request.signal.aborted) {
      return;
    }
    plan.value = prepared;
    branchName.value = prepared.backupBranch ?? '';
    if (!prepared.backupBranch) {
      await confirmCheckout();
    } else {
      loading.value = false;
      await nextTick();
      dialog.value?.querySelector<HTMLInputElement>('input')?.select();
    }
  } catch (cause: unknown) {
    if (!request.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!request.signal.aborted) {
      loading.value = false;
    }
  }
}

async function confirmCheckout() {
  if (working.value || !plan.value) {
    return;
  }
  working.value = true;
  branchError.value = '';
  error.value = '';
  try {
    const result = await props.execute({
      target: plan.value.target,
      expected: plan.value.current,
      backupBranch: plan.value.backupBranch ? branchName.value : undefined,
    });
    if (!lifecycle.signal.aborted) {
      emit('checkedOut', result);
      emit('close');
    }
  } catch (cause: unknown) {
    if (lifecycle.signal.aborted) {
      return;
    }
    const message = cause instanceof Error ? cause.message : String(cause);
    if (cause instanceof GitCheckoutError) {
      backupCreated.value = cause.checkout.backupBranch ?? backupCreated.value;
      if (cause.checkout.issue === GitCheckoutIssue.branchExists
        || cause.checkout.issue === GitCheckoutIssue.branchNameConflict
        || cause.checkout.issue === GitCheckoutIssue.invalidBranchName) {
        branchError.value = message;
        return;
      }
      error.value = message;
    } else {
      error.value = t('checkout.unknownResult', { error: message });
    }
    plan.value = undefined;
  } finally {
    if (!lifecycle.signal.aborted) {
      working.value = false;
      emit('changed');
      if (branchError.value) {
        await nextTick();
        dialog.value?.querySelector<HTMLInputElement>('input')?.focus();
      }
    }
  }
}

onMounted(() => {
  void prepare();
});
onUnmounted(() => {
  lifecycle.abort();
  controller?.abort();
});
</script>

<template>
  <dialog
    ref="dialog"
    class="checkout-dialog"
    aria-labelledby="checkout-title"
    :aria-busy="loading || working"
    @cancel="working ? $event.preventDefault() : emit('close')"
  >
    <div class="content">
      <header class="heading">
        <h2 id="checkout-title">
          {{ error ? t('checkout.failed')
            : plan?.backupBranch ? t('checkout.backupTitle')
              : branch ? t('historyActions.checkoutBranch', { branch }) : t('checkout.title') }}
        </h2>
        <div
          class="revisions"
          :aria-label="plan?.current.head
            ? t('checkout.fromTo', { head: plan.current.head, target })
            : t('checkout.targetCommit', { target })"
        >
          <template v-if="plan?.current.head">
            <code>{{ plan.current.head.slice(0, 8) }}</code>
            <span aria-hidden="true">→</span>
          </template>
          <span v-else>{{ t('checkout.target') }}</span>
          <code>{{ target.slice(0, 8) }}</code>
        </div>
      </header>
      <p
        v-if="working || loading"
        class="status"
        role="status"
      >
        {{ working ? t('checkout.working') : t('checkout.checking') }}
      </p>
      <form
        v-else-if="plan?.backupBranch"
        id="checkout-backup-form"
        @submit.prevent="confirmCheckout"
      >
        <p class="warning">
          <span
            class="warning-icon"
            aria-hidden="true"
          >⚠︎</span>
          <span>{{ t('checkout.backupWarning') }}</span>
        </p>
        <div class="branch-field">
          <label for="checkout-backup-branch">{{ t('checkout.backupName') }}</label>
          <input
            id="checkout-backup-branch"
            v-model="branchName"
            autocomplete="off"
            spellcheck="false"
            :aria-invalid="!!branchError"
            :aria-describedby="branchError ? 'checkout-branch-error' : undefined"
            @input="branchError = ''"
          >
          <p
            v-if="branchError"
            id="checkout-branch-error"
            class="error branch-error"
            role="alert"
          >
            {{ branchError }}
          </p>
        </div>
      </form>
      <p
        v-if="backupCreated"
        class="backup-created"
      >
        <i18n-t
          keypath="checkout.backupPreserved"
          tag="span"
          scope="global"
        >
          <template #branch>
            <code>{{ backupCreated }}</code>
          </template>
        </i18n-t>
      </p>
      <p
        v-if="error"
        class="error diagnostic"
        role="alert"
      >
        {{ error }}
      </p>
    </div>
    <footer>
      <button
        :disabled="working"
        @click="emit('close')"
      >
        {{ error ? t('common.close') : t('common.cancel') }}
      </button>
      <button
        v-if="error"
        :disabled="loading || working"
        @click="prepare"
      >
        {{ t('checkout.continue') }}
      </button>
      <button
        v-else-if="plan?.backupBranch && !loading"
        type="submit"
        form="checkout-backup-form"
        class="primary"
        :disabled="working || !branchName.trim()"
      >
        {{ t('checkout.backupAndCheckout') }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped lang="less">
.checkout-dialog {
  box-sizing: border-box;
  width: min(510px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 0;
  border: 1px solid var(--divider);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font: 400 14px/1.5 var(--font-sans);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--text) 8%, transparent);
  overflow: auto;
}
.checkout-dialog::backdrop { background: #18223466; }
.content { padding: 21px 28px 19px; }
.heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 16px;
}
.checkout-dialog h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: -.3px;
}
.checkout-dialog p { margin: 0; }
.revisions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font: 400 12px/1.5 var(--font-sans);
  letter-spacing: .1px;
  white-space: nowrap;
}
.revisions code { font: inherit; font-family: var(--font-mono); }
.checkout-dialog .warning {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 6px;
  color: var(--muted);
}
.warning-icon {
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  color: var(--modified);
  font-size: 16px;
  line-height: 1;
}
.branch-field {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: 5px 14px;
  margin-top: 18px;
}
.branch-field label {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.checkout-dialog input {
  box-sizing: border-box;
  display: block;
  width: 100%;
  min-width: 0;
  height: 40px;
  padding: 8px 11px;
  border: 1px solid var(--divider);
  border-radius: 5px;
  background: var(--surface);
  color: var(--text);
  font: 400 13px/1.5 var(--font-sans);
}
.checkout-dialog input[aria-invalid='true'] { border-color: var(--error); }
.error { color: var(--error); }
.branch-error { grid-column: 2; font-size: 12px; overflow-wrap: anywhere; }
.checkout-dialog .status,
.checkout-dialog .backup-created,
.checkout-dialog .diagnostic { margin-top: 14px; }
.backup-created code { font-family: var(--font-sans); }
.diagnostic { white-space: pre-wrap; overflow-wrap: anywhere; }
code { overflow-wrap: anywhere; }
footer {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 28px;
  border-top: 1px solid var(--divider);
}
.checkout-dialog button {
  box-sizing: border-box;
  min-height: 36px;
  padding: 7px 16px;
  border: 1px solid var(--divider);
  border-radius: 5px;
  font-size: 13px;
  line-height: 1.5;
  white-space: nowrap;
}
button.primary {
  padding-inline: 18px;
  border-color: var(--accent);
  background: var(--accent);
  color: white;
  font-weight: 500;
}
.checkout-dialog button:hover:not(:disabled) { background: var(--hover); }
.checkout-dialog button.primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 90%, var(--text));
}
button:disabled { opacity: .5; cursor: default; }
@media (max-width: 430px) {
  .content { padding: 18px; }
  footer { padding: 11px 18px; }
  .branch-field { column-gap: 10px; }
}
</style>
