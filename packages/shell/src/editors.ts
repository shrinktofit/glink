import { stat } from 'node:fs/promises';
import { isAbsolute, normalize } from 'node:path';
import process from 'node:process';
import { findVisualStudioCode as findWindows } from './windows.ts';
import { findVisualStudioCode as findMacOS } from './macos.ts';
import { findVisualStudioCode as findLinux } from './linux.ts';
import { pathExists } from './path-exists.ts';
import { launchApplication } from './launch-application.ts';

export class EditorNotFoundError extends Error {
  constructor() {
    super('Visual Studio Code was not found. Specify its application path and try again.');
    this.name = 'EditorNotFoundError';
  }
}

let cachedPath: string | undefined;

export async function findVisualStudioCode(): Promise<string | undefined> {
  if (cachedPath) {
    if (await pathExists(cachedPath)) {
      return cachedPath;
    }
    cachedPath = undefined;
  }
  switch (process.platform) {
  case 'win32':
    cachedPath = await findWindows();
    break;
  case 'darwin':
    cachedPath = await findMacOS();
    break;
  case 'linux':
    cachedPath = await findLinux();
    break;
  default:
    throw new Error(`Opening Visual Studio Code is not supported on ${process.platform}.`);
  }
  return cachedPath;
}

export async function openInVisualStudioCode(
  directories: readonly string[],
  options: { applicationPath?: string } = {},
): Promise<void> {
  if (!directories.length) {
    throw new Error('At least one directory is required.');
  }
  const paths = [...new Set(directories.map((directory) => {
    if (!isAbsolute(directory)) {
      throw new Error(`An absolute directory path is required: ${directory}`);
    }
    return normalize(directory);
  }))];
  for (const path of paths) {
    if (!(await stat(path)).isDirectory()) {
      throw new Error(`Not a directory: ${path}`);
    }
  }
  const application = options.applicationPath ?? await findVisualStudioCode();
  if (!application) {
    throw new EditorNotFoundError();
  }
  if (!isAbsolute(application)) {
    throw new Error(`An absolute application path is required: ${application}`);
  }
  const info = await stat(application);
  const macOSBundle = process.platform === 'darwin' && application.endsWith('.app');
  if (macOSBundle ? !info.isDirectory() : !info.isFile()) {
    throw new Error(`Invalid Visual Studio Code application path: ${application}`);
  }
  if (process.platform === 'win32' && !application.toLowerCase().endsWith('.exe')) {
    throw new Error('Select the Visual Studio Code executable (.exe), not its .cmd launcher.');
  }
  if (macOSBundle) {
    await launchApplication('/usr/bin/open', [
      '-n',
      '-a',
      application,
      '--args',
      '--new-window',
      ...paths,
    ]);
  } else {
    await launchApplication(application, ['--new-window', ...paths]);
  }
}
