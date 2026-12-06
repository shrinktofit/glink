import { stat } from 'node:fs/promises';
import { isAbsolute, normalize } from 'node:path';
import process from 'node:process';
import { launchApplication } from './launch-application.ts';

export function getFileManagerName(): string {
  switch (process.platform) {
  case 'win32':
    return 'File Explorer';
  case 'darwin':
    return 'Finder';
  case 'linux':
    return 'File Manager';
  default:
    throw new Error(`Opening a file manager is not supported on ${process.platform}.`);
  }
}

export async function openInFileManager(directory: string): Promise<void> {
  if (!isAbsolute(directory)) {
    throw new Error(`An absolute directory path is required: ${directory}`);
  }
  const path = normalize(directory);
  if (!(await stat(path)).isDirectory()) {
    throw new Error(`Not a directory: ${path}`);
  }
  switch (process.platform) {
  case 'win32':
    await launchApplication('explorer.exe', [path]);
    break;
  case 'darwin':
    await launchApplication('/usr/bin/open', [path]);
    break;
  case 'linux':
    await launchApplication('xdg-open', [path]);
    break;
  default:
    throw new Error(`Opening a file manager is not supported on ${process.platform}.`);
  }
}
