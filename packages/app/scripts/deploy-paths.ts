import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appDirectory = fileURLToPath(new URL('../', import.meta.url));
export const workspaceDirectory = fileURLToPath(new URL('../../../', import.meta.url));
export const stagingDirectory = join(appDirectory, '.deploy', 'staging');
