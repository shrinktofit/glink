export const visualStudioCodePath = '/api/shell/vscode';
export const shellPath = '/api/shell';
export const fileManagerPath = `${shellPath}/file-manager`;

export interface ShellInfo {
  fileManagerName: string;
}

export interface OpenVisualStudioCodeInput {
  directories: readonly string[];
  applicationPath?: string;
}
