import { homedir } from 'node:os';
import { join } from 'node:path';
import which from 'which';
import { pathExists } from './path-exists.ts';

// Installation paths adapted from GitHub Desktop. See THIRD-PARTY-NOTICES.md.
export async function findVisualStudioCode() {
  const command = await which('code', { nothrow: true });
  if (command) {
    return command;
  }
  for (const path of [
    '/usr/share/code/bin/code',
    '/snap/bin/code',
    '/usr/bin/code',
    '/mnt/c/Program Files/Microsoft VS Code/bin/code',
    '/var/lib/flatpak/app/com.visualstudio.code/current/active/export/bin/com.visualstudio.code',
    join(
      homedir(),
      '.local/share/flatpak/app/com.visualstudio.code',
      'current/active/export/bin/com.visualstudio.code',
    ),
  ]) {
    if (await pathExists(path)) {
      return path;
    }
  }
  return undefined;
}
