import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { visualStudioCodePath } from '@glink/protocol/shell';
import { openInVisualStudioCode } from '@glink/shell/editors';
import { openInFileManager } from '@glink/shell/file-manager';
import { GlinkServer } from '../src/server.ts';

vi.mock('@glink/shell/editors', () => ({ openInVisualStudioCode: vi.fn() }));
vi.mock('@glink/shell/file-manager', () => ({
  getFileManagerName: () => 'Finder',
  openInFileManager: vi.fn(),
}));
const open = vi.mocked(openInVisualStudioCode);
const openDirectory = vi.mocked(openInFileManager);
const prefix = join(tmpdir(), 'glink-shell-test-');
let directory: string;
let server: GlinkServer;

beforeEach(async () => {
  open.mockReset().mockResolvedValue(undefined);
  openDirectory.mockReset().mockResolvedValue(undefined);
  directory = await mkdtemp(prefix);
  const webRoot = join(directory, 'web');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'index.html'), '<html>Shell fixture</html>');
  server = await GlinkServer.start({
    glinkHome: join(directory, 'home'),
    glinkVersion: '1.0.0',
    webRoot,
    cacheFrontendFiles: false,
    host: '127.0.0.1',
    port: 0,
  });
});
afterEach(async () => {
  await server.close();
  if (!directory.startsWith(prefix)) {
    throw new Error('Unexpected shell test directory.');
  }
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function request(body: unknown) {
  return new Request(new URL(`${visualStudioCodePath}/open`, server.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Shared VS Code opening API and host preferences', () => {
  it('reports the host file manager and opens the requested directory over both transports',
    async () => {
      /// @case A browser on another OS asks the Glink host which file manager it uses.
      /// @expect Use the host label and open the exact folder through HTTP and app protocol alike.
      const response = await fetch(new URL('/api/shell', server.url));
      expect(await response.json()).toEqual({ fileManagerName: 'Finder' });
      const input = { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directory }) };
      expect((await fetch(new URL('/api/shell/file-manager/open', server.url), input)).status)
        .toBe(200);
      expect((await server.fetch(new Request('app://glink/api/shell/file-manager/open', input)))
        .status).toBe(200);
      expect(openDirectory.mock.calls).toEqual([[directory], [directory]]);
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid file-manager requests before invoking the desktop shell', async () => {
    /// @case A client submits an empty path for opening a directory.
    /// @expect Return a client error without opening a file manager.
    const response = await server.fetch(new Request('app://glink/api/shell/file-manager/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: '' }),
    }));
    expect(response.status).toBe(400);
    expect(openDirectory).not.toHaveBeenCalled();
  });

  it('opens selected roots through HTTP and the custom-protocol handler', async () => {
    /// @case Browser and Electron clients submit multiple selected worktree paths.
    /// @expect Both transports invoke the same platform-independent operation exactly once.
    const directories = [join(directory, 'parent'), join(directory, 'parent', 'child')];
    expect((await fetch(request({ directories }))).status).toBe(200);
    const appRequest = new Request(`app://glink${visualStudioCodePath}/open`,
      request({ directories }));
    expect((await server.fetch(appRequest)).status).toBe(200);
    expect(open.mock.calls).toEqual([
      [directories, { applicationPath: undefined }],
      [directories, { applicationPath: undefined }],
    ]);
  });

  it('remembers an explicit location on the host and can switch back to automatic discovery',
    async () => {
      /// @case An explicit editor location succeeds, then the user later clears the location.
      /// @expect Reuse the host preference until cleared; do not persist project paths.
      const directories = [directory];
      const applicationPath = join(directory, 'custom', 'Code.exe');
      expect((await server.fetch(request({ directories, applicationPath }))).status).toBe(200);
      expect((await server.fetch(request({ directories }))).status).toBe(200);
      expect(open).toHaveBeenLastCalledWith(directories, { applicationPath });
      const preferences = join(directory, 'home', 'shell.json');
      expect(JSON.parse(await readFile(preferences, 'utf8'))).toEqual({
        visualStudioCodePath: applicationPath,
      });
      expect((await server.fetch(request({ directories, applicationPath: '' }))).status).toBe(200);
      expect((await server.fetch(request({ directories }))).status).toBe(200);
      expect(open).toHaveBeenLastCalledWith(directories, { applicationPath: undefined });
    },
  );

  it('returns the failure and current location without pretending to have opened the editor',
    async () => {
      /// @case The configured editor executable was removed after it was saved.
      /// @expect Report the original error and location so the dialog can offer a precise retry.
      const applicationPath = join(directory, 'removed', 'Code.exe');
      await writeFile(join(directory, 'home', 'shell.json'), JSON.stringify({
        visualStudioCodePath: applicationPath,
      }));
      open.mockRejectedValueOnce(new Error('Editor executable is missing'));
      vi.spyOn(console, 'error').mockReturnValue(undefined);
      const response = await server.fetch(request({ directories: [directory] }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: 'Editor executable is missing',
        applicationPath,
      });
    },
  );

  it.each([
    {},
    { directories: [] },
    { directories: [''] },
    { directories: [42] },
  ])(
    'rejects malformed open requests without launching an editor: %j', async (input) => {
      /// @case A client submits an empty or malformed directory list.
      /// @expect Return a client error and perform no external application launch.
      expect((await server.fetch(request(input))).status).toBe(400);
      expect(open).not.toHaveBeenCalled();
    },
  );
});
