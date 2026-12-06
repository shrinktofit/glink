import { EventEmitter } from 'node:events';
import { join, normalize } from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFileManagerName, openInFileManager } from '../src/file-manager.ts';

const system = vi.hoisted(() => ({ stat: vi.fn(), spawn: vi.fn() }));
vi.mock('node:fs/promises', () => ({ stat: system.stat }));
vi.mock('node:child_process', () => ({ spawn: system.spawn }));
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const unref = vi.fn();
const directory = join(process.cwd(), 'folder & 空间 #1');

beforeEach(() => {
  vi.clearAllMocks();
  system.stat.mockResolvedValue({ isDirectory: () => true });
  system.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
});
afterEach(() => Object.defineProperty(process, 'platform', originalPlatform));

describe('Open a directory in the host file manager', () => {
  it.each([
    ['win32', 'explorer.exe', 'File Explorer'],
    ['darwin', '/usr/bin/open', 'Finder'],
    ['linux', 'xdg-open', 'File Manager'],
  ])('opens a literal directory argument on %s', async (platform, command, name) => {
    /// @case A directory name contains spaces, shell metacharacters, and non-ASCII text.
    /// @expect Open that directory on the host without shell interpolation or selecting its parent.
    Object.defineProperty(process, 'platform', { value: platform });
    expect(getFileManagerName()).toBe(name);
    await openInFileManager(directory);
    expect(system.spawn).toHaveBeenCalledWith(
      command,
      [normalize(directory)],
      expect.objectContaining({ detached: true, stdio: 'ignore' }),
    );
    expect(system.spawn.mock.calls[0][2].shell).toBeUndefined();
    expect(unref).toHaveBeenCalledOnce();
  });

  it('does not open a file or a directory that no longer exists', async () => {
    /// @case The requested worktree was deleted or replaced by a file before opening it.
    /// @expect Report the invalid target and never invoke the desktop file manager.
    system.stat.mockRejectedValueOnce(Object.assign(new Error('Missing directory'), {
      code: 'ENOENT',
    }));
    await expect(openInFileManager(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    system.stat.mockResolvedValueOnce({ isDirectory: () => false });
    await expect(openInFileManager(directory)).rejects.toThrow('Not a directory');
    expect(system.spawn).not.toHaveBeenCalled();
  });

  it('reports an unavailable system file manager command', async () => {
    /// @case The host has no executable for its default file manager launcher.
    /// @expect Reject with the actual error so the application can display a retryable failure.
    const error = Object.assign(new Error('xdg-open is missing'), { code: 'ENOENT' });
    system.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref });
      queueMicrotask(() => child.emit('error', error));
      return child;
    });
    await expect(openInFileManager(directory)).rejects.toBe(error);
  });
});
