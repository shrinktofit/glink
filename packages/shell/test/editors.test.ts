import { EventEmitter } from 'node:events';
import { join, normalize } from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const system = vi.hoisted(() => ({
  stat: vi.fn(),
  spawn: vi.fn(),
  registry: vi.fn(),
  appPath: vi.fn(),
  which: vi.fn(),
}));
vi.mock('node:fs/promises', () => ({ stat: system.stat }));
vi.mock('node:child_process', () => ({ spawn: system.spawn }));
vi.mock('registry-js', () => ({
  HKEY: { HKEY_CURRENT_USER: 'HKEY_CURRENT_USER', HKEY_LOCAL_MACHINE: 'HKEY_LOCAL_MACHINE' },
  RegistryValueType: { REG_SZ: 'REG_SZ' },
  enumerateValues: system.registry,
}));
vi.mock('app-path', () => ({ default: system.appPath }));
vi.mock('which', () => ({ default: system.which }));

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const entries = new Map<string, boolean>();
const unref = vi.fn();
const base = join(process.cwd(), 'fixture');

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  entries.clear();
  system.which.mockResolvedValue(undefined);
  system.registry.mockReturnValue([]);
  system.stat.mockImplementation((path: string) => {
    if (!entries.has(path)) {
      return Promise.reject(Object.assign(new Error(`Missing: ${path}`), { code: 'ENOENT' }));
    }
    return Promise.resolve({
      isDirectory: () => entries.get(path),
      isFile: () => !entries.get(path),
    });
  });
  system.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform);
  vi.unstubAllEnvs();
});

function platform(value: string) {
  Object.defineProperty(process, 'platform', { value });
}

describe('Cross-platform VS Code installation discovery and folder opening', () => {
  it('finds a system installation even when the user installation keys are absent', async () => {
    /// @case Only the system ARM64 installation is registered; code is absent from PATH.
    /// @expect Locate that installation using its publisher and installation directory.
    platform('win32');
    const executable = join(base, 'Code.exe');
    entries.set(executable, false);
    system.registry.mockImplementation((_hive, key: string) => key.includes('A5270FC5')
      ? [
        { name: 'DisplayName', type: 'REG_SZ', data: 'Microsoft Visual Studio Code' },
        { name: 'Publisher', type: 'REG_SZ', data: 'Microsoft Corporation' },
        { name: 'InstallLocation', type: 'REG_SZ', data: base },
      ]
      : []);
    const { findVisualStudioCode } = await import('../src/editors.ts');
    expect(await findVisualStudioCode()).toBe(executable);
    expect(system.which).not.toHaveBeenCalled();
  });

  it('finds a portable Windows installation through its PATH launcher', async () => {
    /// @case A portable installation has no registry entry but exposes bin/code.cmd in PATH.
    /// @expect Return Code.exe so worktree paths never have to pass through cmd.exe.
    platform('win32');
    system.which.mockResolvedValue(join(base, 'bin', 'code.cmd'));
    entries.set(join(base, 'Code.exe'), false);
    const { findVisualStudioCode } = await import('../src/editors.ts');
    expect(await findVisualStudioCode()).toBe(join(base, 'Code.exe'));
  });

  it('rediscovers after an installation is removed without caching absence', async () => {
    /// @case VS Code is absent, then installed, then moved to a different PATH location.
    /// @expect Each retry can discover the current installation rather than retaining stale state.
    platform('linux');
    const { findVisualStudioCode } = await import('../src/editors.ts');
    expect(await findVisualStudioCode()).toBeUndefined();
    const first = join(base, 'first-code');
    entries.set(first, false);
    system.which.mockResolvedValue(first);
    expect(await findVisualStudioCode()).toBe(first);
    entries.delete(first);
    const second = join(base, 'second-code');
    entries.set(second, false);
    system.which.mockResolvedValue(second);
    expect(await findVisualStudioCode()).toBe(second);
  });

  it('discovers a macOS application by Bundle ID without a shell command', async () => {
    /// @case The macOS application is registered but code was never installed into PATH.
    /// @expect Find the registered application using com.microsoft.VSCode.
    platform('darwin');
    system.appPath.mockResolvedValue('/Volumes/Applications/Visual Studio Code.app');
    entries.set('/Volumes/Applications/Visual Studio Code.app', true);
    const { findVisualStudioCode } = await import('../src/editors.ts');
    expect(await findVisualStudioCode()).toBe('/Volumes/Applications/Visual Studio Code.app');
    expect(system.appPath).toHaveBeenCalledWith('com.microsoft.VSCode');
    expect(system.which).not.toHaveBeenCalled();
  });

  it('keeps unexpected macOS lookup errors visible', async () => {
    /// @case Application lookup fails for a reason other than an unregistered application.
    /// @expect Propagate the original error rather than reporting VS Code as simply absent.
    platform('darwin');
    const error = new Error('Launch Services failed');
    system.appPath.mockRejectedValue(error);
    const { findVisualStudioCode } = await import('../src/editors.ts');
    await expect(findVisualStudioCode()).rejects.toBe(error);
  });

  it('discovers Linux Flatpak installations when code is absent from PATH', async () => {
    /// @case VS Code is installed through system Flatpak with no code command on PATH.
    /// @expect Use the exported Flatpak application launcher.
    platform('linux');
    const path = '/var/lib/flatpak/app/com.visualstudio.code'
      + '/current/active/export/bin/com.visualstudio.code';
    entries.set(path, false);
    const { findVisualStudioCode } = await import('../src/editors.ts');
    expect(await findVisualStudioCode()).toBe(path);
  });

  it('opens selected parent and child folders together with literal path arguments', async () => {
    /// @case A parent, its child, and a duplicate parent have shell characters in their names.
    /// @expect Launch once, retain both roots, remove only duplicates, and detach from Glink.
    platform('win32');
    const applicationPath = join(base, 'Code.exe');
    const parent = join(base, 'space & quote\' project');
    const child = join(parent, 'nested');
    entries.set(applicationPath, false);
    entries.set(parent, true);
    entries.set(child, true);
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1');
    vi.stubEnv('VSCODE_DEV', '1');
    const { openInVisualStudioCode } = await import('../src/editors.ts');
    await openInVisualStudioCode([parent, child, parent], { applicationPath });
    expect(system.spawn).toHaveBeenCalledOnce();
    const [executable, args, options] = system.spawn.mock.calls[0];
    expect(executable).toBe(applicationPath);
    expect(args).toEqual(['--new-window', normalize(parent), normalize(child)]);
    expect(options.shell).toBeUndefined();
    expect(options.detached).toBe(true);
    expect(options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(options.env.VSCODE_DEV).toBeUndefined();
    expect(process.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(unref).toHaveBeenCalledOnce();
  });

  it('opens macOS bundles through the system launcher with new-window arguments', async () => {
    /// @case A macOS application bundle and a worktree are supplied explicitly.
    /// @expect Pass CLI arguments to the app without executing the bundle directory.
    platform('darwin');
    const applicationPath = join(base, 'Visual Studio Code.app');
    const directory = join(base, 'worktree');
    entries.set(applicationPath, true);
    entries.set(directory, true);
    const { openInVisualStudioCode } = await import('../src/editors.ts');
    await openInVisualStudioCode([directory], { applicationPath });
    expect(system.spawn.mock.calls[0].slice(0, 2)).toEqual([
      '/usr/bin/open',
      [
        '-n',
        '-a',
        applicationPath,
        '--args',
        '--new-window',
        directory,
      ],
    ]);
  });

  it('rejects missing folders before launching any editor', async () => {
    /// @case One of the selected worktrees was removed before the action was executed.
    /// @expect Report the missing path without opening an incomplete set of roots.
    const { openInVisualStudioCode } = await import('../src/editors.ts');
    await expect(openInVisualStudioCode([join(base, 'missing')])).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(system.spawn).not.toHaveBeenCalled();
  });

  it('reports failure when the OS refuses to create the editor process', async () => {
    /// @case The OS refuses to create the requested editor process.
    /// @expect Reject with the actual permission failure so the UI can report it.
    const applicationPath = join(base, 'Code.exe');
    entries.set(applicationPath, false);
    entries.set(base, true);
    const error = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
    system.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref });
      queueMicrotask(() => child.emit('error', error));
      return child;
    });
    const { openInVisualStudioCode } = await import('../src/editors.ts');
    await expect(openInVisualStudioCode([base], { applicationPath })).rejects.toBe(error);
  });
});
