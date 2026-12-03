<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, ref, watch } from 'vue';
import { VMenu } from 'vuetify/components/VMenu';
import { VList } from 'vuetify/components/VList';
import { VTooltip } from 'vuetify/components/VTooltip';
import type { GitCommitInput } from '@glink/protocol/git';

const { t } = useI18n();

const props = defineProps<{
  busy?: boolean;
  loading?: boolean;
  hasStagedChanges: boolean;
  submitDisabled?: boolean;
  previousMessage?: string;
  commitBlockedReason?: string;
  amendBlockedReason?: string;
  commitLabel?: string;
  summaryLabel?: string;
  descriptionLabel?: string;
}>();
const summary = defineModel<string>('summary', { default: '' });
const description = defineModel<string>('description', { default: '' });
const amend = defineModel<boolean>('amend', { default: false });
const emit = defineEmits<{ submit: [input: GitCommitInput] }>();
const menu = ref(false);
const amendReason = computed(() => props.amendBlockedReason
  ?? (props.previousMessage === undefined ? t('git.noCommitToAmend') : undefined));
const blockedReason = computed(() => props.loading
  ? t('common.loading')
  : amend.value ? amendReason.value : props.commitBlockedReason);
const appendReason = computed(() => props.loading
  ? t('common.loading')
  : amendReason.value ?? (props.hasStagedChanges ? undefined : t('git.noStagedChanges')));
const canSubmit = computed(() => {
  return !props.busy && !props.loading && !props.submitDisabled && !!summary.value.trim()
    && !blockedReason.value
    && (amend.value ? props.previousMessage !== undefined : props.hasStagedChanges);
});

watch(amend, (enabled) => {
  if (enabled && !summary.value && props.previousMessage) {
    const [first, ...rest] = props.previousMessage.split('\n');
    summary.value = first;
    description.value = rest.join('\n').trim();
  }
});

function chooseMode(isAmend: boolean) {
  if (!props.busy && !props.loading && !(isAmend && amendReason.value)) {
    amend.value = isAmend;
    menu.value = false;
  }
}

function append() {
  if (!props.busy && !appendReason.value) {
    menu.value = false;
    emit('submit', { amend: true, noEdit: true });
  }
}

function finishSubmission(keepDraft = false) {
  if (!keepDraft) {
    summary.value = '';
    description.value = '';
  }
  amend.value = false;
  menu.value = false;
}

defineExpose({ chooseMode, finishSubmission });

function submit() {
  if (canSubmit.value) {
    const detail = description.value.trim();
    emit('submit', {
      message: summary.value.trim() + (detail ? `\n\n${detail}` : ''),
      amend: amend.value,
    });
  }
}
</script>

<template>
  <form
    class="commit-form"
    @submit.prevent="submit"
  >
    <input
      v-model="summary"
      :aria-label="summaryLabel ?? t('git.commitMessage')"
      :placeholder="t('git.commitSubject')"
      :disabled="busy"
    >
    <textarea
      v-model="description"
      :aria-label="descriptionLabel ?? t('git.commitDescription')"
      :placeholder="t('common.description')"
      :disabled="busy"
      rows="2"
      @keydown.ctrl.enter.prevent="submit"
      @keydown.meta.enter.prevent="submit"
    />
    <div class="actions">
      <div class="submit-split">
        <v-tooltip
          :text="blockedReason"
          :disabled="!blockedReason"
          location="top"
        >
          <template #activator="{ props: tooltipProps }">
            <span
              v-bind="tooltipProps"
              class="submit-target"
            >
              <button
                type="submit"
                class="submit-main"
                :disabled="!canSubmit"
              >
                {{ busy ? t('git.committing')
                  : amend ? t('git.amend') : commitLabel ?? t('git.commit') }}
              </button>
            </span>
          </template>
        </v-tooltip>
        <v-menu
          v-model="menu"
          location="top end"
          :transition="false"
          content-class="command-menu-overlay"
        >
          <template #activator="{ props: menuProps }">
            <button
              v-bind="menuProps"
              type="button"
              class="mode-toggle"
              :aria-label="t('git.commitOptions')"
              :disabled="busy"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="m4.5 9.5 3.5-3 3.5 3"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </button>
          </template>
          <v-list
            class="command-menu"
            role="menu"
            :aria-label="t('git.commitOptions')"
          >
            <button
              type="button"
              role="menuitemradio"
              :aria-checked="!amend"
              :disabled="busy || loading"
              @click="chooseMode(false)"
            >
              <span
                class="mode-mark"
                aria-hidden="true"
              ><span class="mode-radio" /></span>
              {{ t('git.commitMode') }}
            </button>
            <v-tooltip
              :text="amendReason"
              :disabled="!amendReason"
              location="top"
            >
              <template #activator="{ props: tooltipProps }">
                <span
                  v-bind="tooltipProps"
                  class="mode-reason"
                  :data-reason="amendReason"
                >
                  <button
                    type="button"
                    role="menuitemradio"
                    :aria-checked="amend"
                    :disabled="busy || loading || !!amendReason"
                    @click="chooseMode(true)"
                  >
                    <span
                      class="mode-mark"
                      aria-hidden="true"
                    ><span class="mode-radio" /></span>
                    {{ t('git.amendMode') }}
                  </button>
                </span>
              </template>
            </v-tooltip>
            <hr role="separator">
            <v-tooltip
              :text="appendReason"
              :disabled="!appendReason"
              location="top"
            >
              <template #activator="{ props: tooltipProps }">
                <span
                  v-bind="tooltipProps"
                  class="append-reason"
                  :data-reason="appendReason"
                >
                  <button
                    type="button"
                    role="menuitem"
                    :disabled="busy || !!appendReason"
                    @click="append"
                  >
                    <span
                      class="mode-mark"
                      aria-hidden="true"
                    />
                    {{ t('git.appendToLastCommit') }}
                  </button>
                </span>
              </template>
            </v-tooltip>
          </v-list>
        </v-menu>
      </div>
    </div>
  </form>
</template>

<style scoped lang="less">
.commit-form {
  display: flex;
  flex-direction: column;
  gap: .3em;
  height: 100%;
  padding: 12px;
  input, textarea {
    width: 100%;
    border: 1px solid var(--divider);
    border-radius: 4px;
    padding: .35em .6em;
    background: var(--surface);
    color: var(--text);
    font-size: 12px;
    &:focus { outline: 1px solid var(--accent); }
  }
  textarea { flex: 1; min-height: 2em; resize: none; }
}
.actions {
  display: flex;
  align-items: center;
  font-size: .8125rem;
}
.submit-split { display: inline-flex; margin-left: auto; }
.submit-target { display: inline-flex; }
.submit-main, .mode-toggle { background: var(--accent); border: 1px solid var(--accent);
  color: #fff; padding: .4em .8em; white-space: nowrap; }
.submit-main:hover:not(:disabled), .mode-toggle:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 85%, #000);
}
.submit-main { border-radius: .45em 0 0 .45em; min-width: 6em; }
.mode-toggle { border-radius: 0 .45em .45em 0; border-left: 1px solid #ffffff55;
  padding: .4em .5em; }
.mode-toggle svg { display: block; width: 16px; height: 16px; }
.submit-main:disabled, .mode-toggle:disabled { opacity: .45; cursor: default; }
.mode-reason, .append-reason { display: block; }
.mode-mark { display: inline-flex; align-items: center; justify-content: center;
  width: 14px; height: 14px; margin-right: 8px; flex-shrink: 0; }
.mode-radio { display: grid; place-items: center; width: 11px; height: 11px;
  border: 1px solid currentColor; border-radius: 50%; }
.command-menu [aria-checked='true'] .mode-radio::after {
  content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor;
}
.command-menu [aria-checked='true'] { color: var(--accent); background: var(--selected); }
</style>
