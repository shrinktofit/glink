import { ref } from 'vue';
import { defineStore } from 'pinia';
import {
  fileManagerPath,
  shellPath,
  visualStudioCodePath,
  type OpenVisualStudioCodeInput,
  type ShellInfo,
} from '@glink/protocol/shell';

export enum ShellTarget {
  visualStudioCode = 'vscode',
  fileManager = 'file-manager',
}

export const useShellStore = defineStore('shell', () => {
  const busy = ref(false);
  const failedDirectories = ref<readonly string[]>([]);
  const error = ref('');
  const applicationPath = ref('');
  const failedTarget = ref<ShellTarget>();
  const fileManagerName = ref<string>();
  const infoError = ref('');

  async function loadInfo() {
    if (fileManagerName.value) {
      return;
    }
    infoError.value = '';
    try {
      const response = await fetch(shellPath);
      const result = await response.json() as ShellInfo & { error?: string };
      if (!response.ok) {
        throw new Error(result.error ?? `Request failed (${response.status}).`);
      }
      fileManagerName.value = result.fileManagerName;
    } catch (cause) {
      infoError.value = cause instanceof Error ? cause.message : String(cause);
    }
  }

  async function open(target: ShellTarget, directories: readonly string[], path?: string) {
    if (busy.value) {
      return;
    }
    busy.value = true;
    error.value = '';
    try {
      const input: OpenVisualStudioCodeInput | { directory: string }
        = target === ShellTarget.visualStudioCode
          ? { directories, applicationPath: path }
          : { directory: directories[0] };
      const endpoint = target === ShellTarget.visualStudioCode
        ? visualStudioCodePath
        : fileManagerPath;
      const response = await fetch(`${endpoint}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const result = await response.json() as { error?: string; applicationPath?: string };
      if (!response.ok) {
        applicationPath.value = result.applicationPath ?? path ?? '';
        throw new Error(result.error ?? `Request failed (${response.status}).`);
      }
      failedDirectories.value = [];
    } catch (cause) {
      failedTarget.value = target;
      failedDirectories.value = [...directories];
      error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy.value = false;
    }
  }

  function openInVisualStudioCode(directories: readonly string[], path?: string) {
    return open(ShellTarget.visualStudioCode, directories, path);
  }

  function openInFileManager(directory: string) {
    return open(ShellTarget.fileManager, [directory]);
  }

  function retry() {
    const path = failedTarget.value === ShellTarget.visualStudioCode
      ? applicationPath.value.trim()
      : undefined;
    return open(failedTarget.value!, failedDirectories.value, path);
  }

  function dismiss() {
    if (!busy.value) {
      failedDirectories.value = [];
      error.value = '';
    }
  }

  return {
    busy,
    failedDirectories,
    error,
    applicationPath,
    failedTarget,
    fileManagerName,
    infoError,
    loadInfo,
    openInVisualStudioCode,
    openInFileManager,
    retry,
    dismiss,
  };
});
