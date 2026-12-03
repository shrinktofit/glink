<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitService } from '../../git/git-service.ts';
import type { GitDiscardTarget } from '../../git/git-discard-target.ts';
import GitActionDialog from './git-action-dialog.vue';

const props = defineProps<{
  git: GitService;
  targets: readonly GitDiscardTarget[];
  refresh: () => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const count = computed(() => props.targets.reduce((sum, target) => sum + target.paths.length, 0));
const working = ref(false);
const error = ref('');

async function discard() {
  if (working.value || error.value) {
    return;
  }
  working.value = true;
  let completed = false;
  try {
    for (const target of props.targets) {
      await props.git.discardChanges(target.repoPath, target.paths);
    }
    completed = true;
  } catch (cause: unknown) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    try {
      await props.refresh();
    } catch (cause: unknown) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      completed = false;
    }
    working.value = false;
    if (completed) {
      emit('close');
    }
  }
}
</script>

<template>
  <git-action-dialog
    :title="t('discardChanges.title', { count }, count)"
    :working="working"
    @close="emit('close')"
  >
    <p>{{ t('discardChanges.description') }}</p>
    <div class="files">
      <section
        v-for="target in targets"
        :key="target.repoPath"
      >
        <p
          v-if="targets.length > 1"
          class="repository muted"
        >
          {{ target.repoPath }}
        </p>
        <ul>
          <li
            v-for="path in target.paths"
            :key="path"
          >
            {{ path }}
          </li>
        </ul>
      </section>
    </div>
    <p class="warning">
      {{ t('discardChanges.warning') }}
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
        class="destructive"
        :disabled="working || !!error"
        @click="discard"
      >
        {{ working ? t('discardChanges.working') : t('discardChanges.confirm') }}
      </button>
    </template>
  </git-action-dialog>
</template>

<style scoped lang="less">
.files { max-height: 15em; overflow: auto; margin: 14px 0; }
ul { padding-left: 1.4em; font-size: 13px; }
li { margin: 4px 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.repository { overflow-wrap: anywhere; }
</style>
