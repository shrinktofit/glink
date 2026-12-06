import { dirname, extname, join } from 'node:path';
import which from 'which';
import { pathExists } from './path-exists.ts';

// Adapted from GitHub Desktop. See THIRD-PARTY-NOTICES.md.
export async function findVisualStudioCode() {
  const { enumerateValues, HKEY, RegistryValueType } = await import('registry-js');
  const uninstall = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
  const keys = [
    [HKEY.HKEY_CURRENT_USER, `${uninstall}\\{771FD6B0-FA20-440A-A002-3B3BAC16DC50}_is1`],
    [HKEY.HKEY_CURRENT_USER, `${uninstall}\\{D628A17A-9713-46BF-8D57-E671B46A741E}_is1`],
    [HKEY.HKEY_CURRENT_USER, `${uninstall}\\{D9E514E7-1A56-452D-9337-2990C0DC4310}_is1`],
    [HKEY.HKEY_LOCAL_MACHINE, `${uninstall}\\{EA457B21-F73E-494C-ACAB-524FDE069978}_is1`],
    [HKEY.HKEY_LOCAL_MACHINE,
      'SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
      + '\\{F8A2A208-72B3-4D61-95FC-8A65D340689B}_is1'],
    [HKEY.HKEY_LOCAL_MACHINE, `${uninstall}\\{A5270FC5-65AD-483E-AC30-2C276B63D0AC}_is1`],
  ] as const;
  for (const [hive, key] of keys) {
    const values = enumerateValues(hive, key);
    const value = (name: string) => {
      const entry = values.find((entry) => entry.name === name);
      return entry?.type === RegistryValueType.REG_SZ ? entry.data : undefined;
    };
    if (!value('DisplayName')?.startsWith('Microsoft Visual Studio Code')
      || !value('Publisher')?.startsWith('Microsoft Corporation')) {
      continue;
    }
    const location = value('InstallLocation');
    if (location) {
      const executable = join(location, 'Code.exe');
      if (await pathExists(executable)) {
        return executable;
      }
    }
  }
  const command = await which('code', { nothrow: true });
  if (command) {
    const executable = extname(command).toLowerCase() === '.exe'
      ? command
      : join(dirname(command), '..', 'Code.exe');
    if (await pathExists(executable)) {
      return executable;
    }
  }
  return undefined;
}
