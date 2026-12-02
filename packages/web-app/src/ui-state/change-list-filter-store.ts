import { useStorage } from '@vueuse/core';
import { defineStore } from 'pinia';
import type { GitFileChange } from '@glink/protocol/git';
import { isTestRelatedFile } from '../git/is-test-related-file.ts';

export const useChangeListFilterStore = defineStore('change-list-filter', () => {
  const hideTests = useStorage('glink.unstaged.hide-tests.v1', false, undefined, {
    writeDefaults: false,
    listenToStorageChanges: false,
  });

  function includesChange(file: Pick<GitFileChange, 'path' | 'conflict'>, staged: boolean) {
    return !!file.conflict || staged || !hideTests.value || !isTestRelatedFile(file.path);
  }

  return { hideTests, includesChange };
});
