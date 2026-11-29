import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  fileDiffPath,
  gitIndexHunkPath,
  GitIndexAction,
  type FileDiffResponse,
  type GitIndexHunkInput,
} from '@glink/protocol/git';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import {
  createTestGitHostingService,
  createTestWorkspaceRequestHandler,
} from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);
const original = Array.from({ length: 60 }, (_, index) => `line ${index + 1}\n`).join('');

describe('Hunk index operations against temporary Git repositories', () => {
  const hosting = createTestGitHostingService();
  const server = createServer();
  const prefix = join(tmpdir(), 'glink-index-hunks-');
  let repoPath: string;
  let origin: string;
  let storeDirectory: string;

  async function git(...args: string[]) {
    const result = await execFileAsync('git', ['-C', repoPath, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return result.stdout;
  }

  async function diff(staged: boolean, path = 'file.txt') {
    const query = new URLSearchParams({ repoPath, path, staged: String(staged) });
    const response = await fetch(`${origin}${fileDiffPath}?${query}`);
    expect(response.status).toBe(200);
    return response.json() as Promise<FileDiffResponse>;
  }

  function change(input: GitIndexHunkInput) {
    return fetch(`${origin}${gitIndexHunkPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  function changeSelection(
    displayed: FileDiffResponse,
    ranges: Array<{ startLineNumber: number; endLineNumber: number }>,
    action = GitIndexAction.stage,
    path = 'file.txt',
  ) {
    return fetch(`${origin}/api/git/index-selection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repoPath,
        path,
        action,
        fingerprint: displayed.indexPatch!.fingerprint,
        ranges,
      }),
    });
  }

  beforeAll(async () => {
    storeDirectory = await mkdtemp(`${prefix}store-`);
    server.on('request', await createTestWorkspaceRequestHandler({
      glinkHome: storeDirectory,
      gitHosting: hosting,
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    repoPath = await mkdtemp(prefix);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Glink Test');
    await git('config', 'user.email', 'test@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await writeFile(join(repoPath, 'file.txt'), original);
    await git('add', '--', 'file.txt');
    await git('commit', '-m', 'Initial');
  });

  afterEach(async () => {
    if (!repoPath.startsWith(prefix)) {
      throw new Error('Unexpected temporary repository path.');
    }
    await rm(repoPath, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
    if (!storeDirectory.startsWith(prefix)) {
      throw new Error('Unexpected temporary workspace store path.');
    }
    await rm(storeDirectory, { recursive: true, force: true });
  });

  it('stages and unstages one hunk without changing another hunk or the working file', async () => {
    /// @case Two distant edits produce separate Git hunks; only the first is selected.
    /// @expect Only that index hunk changes; the working file is never rewritten.
    const modified = original.replace('line 3\n', 'first change\n')
      .replace('line 45\n', 'second change\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const unstaged = await diff(false);
    expect(unstaged.indexPatch?.hunks).toHaveLength(2);
    const stagedResponse = await change({
      path: 'file.txt',
      action: GitIndexAction.stage,
      fingerprint: unstaged.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(stagedResponse.status).toBe(200);
    expect(await git('show', ':file.txt')).toBe(original.replace('line 3\n', 'first change\n'));
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
    const staged = await diff(true);
    expect(staged.indexPatch?.hunks).toHaveLength(1);
    const unstagedResponse = await change({
      path: 'file.txt',
      action: GitIndexAction.unstage,
      fingerprint: staged.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(unstagedResponse.status).toBe(200);
    expect(await git('diff', '--cached')).toBe('');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
  });

  it('rejects a stale diff without applying its old hunk to newer content', async () => {
    /// @case The working file changes again after its diff is displayed.
    /// @expect The request fails and the index remains unchanged.
    await writeFile(join(repoPath, 'file.txt'), original.replace('line 3\n', 'first change\n'));
    const displayed = await diff(false);
    expect(displayed.indexPatch?.hunks).toHaveLength(1);
    await writeFile(join(repoPath, 'file.txt'), original.replace('line 3\n', 'newer change\n'));
    const response = await change({
      path: 'file.txt',
      action: GitIndexAction.stage,
      fingerprint: displayed.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/变化|刷新/u);
    expect(await git('diff', '--cached')).toBe('');
  });

  it('stages and unstages one replacement within a shared hunk', async () => {
    /// @case Two adjacent replacements share a hunk; only the first new-side line is selected.
    /// @expect Its old/new pair changes in the index, without including the adjacent replacement.
    const modified = original.replace('line 3\nline 4\n', 'first change\nsecond change\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const ranges = [{ startLineNumber: 3, endLineNumber: 3 }];
    const staged = await changeSelection(await diff(false), ranges);
    expect(staged.status, await staged.text()).toBe(200);
    expect(await git('show', ':file.txt')).toBe(original.replace('line 3\n', 'first change\n'));
    await git('add', '--', 'file.txt');
    const unstaged = await changeSelection(await diff(true), ranges, GitIndexAction.unstage);
    expect(unstaged.status, await unstaged.text()).toBe(200);
    expect(await git('show', ':file.txt')).toBe(original.replace('line 4\n', 'second change\n'));
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
  });

  it('uses VS Code pairing for replacements with unequal line counts', async () => {
    /// @case One old line becomes three new lines; the middle new line is selected.
    /// @expect The full old span is replaced by just the selected new line.
    const modified = original.replace('line 3\n', 'first\nsecond\nthird\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const response = await changeSelection(await diff(false), [
      { startLineNumber: 4, endLineNumber: 4 },
    ]);
    expect(response.status, await response.text()).toBe(200);
    expect(await git('show', ':file.txt')).toBe(original.replace('line 3\n', 'second\n'));
    await git('add', '--', 'file.txt');
    const reverse = await changeSelection(await diff(true), [
      { startLineNumber: 4, endLineNumber: 4 },
    ], GitIndexAction.unstage);
    expect(reverse.status, await reverse.text()).toBe(200);
    expect(await git('show', ':file.txt'))
      .toBe(original.replace('line 3\n', 'first\nline 3\nthird\n'));
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
  });

  it('applies several selected ranges across hunks with the correct line offsets', async () => {
    /// @case A selected insertion shifts a later selected replacement; ranges overlap as well.
    /// @expect Each selected change applies once while the intervening edit stays unstaged.
    const modified = original.replace('line 3\n', 'line 3\ninserted\n')
      .replace('line 20\n', 'not selected\n').replace('line 45\n', 'selected later\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const response = await changeSelection(await diff(false), [
      { startLineNumber: 4, endLineNumber: 4 },
      { startLineNumber: 46, endLineNumber: 46 },
      { startLineNumber: 45, endLineNumber: 46 },
    ]);
    expect(response.status, await response.text()).toBe(200);
    const partial = original.replace('line 3\n', 'line 3\ninserted\n')
      .replace('line 45\n', 'selected later\n');
    expect(await git('show', ':file.txt')).toBe(partial);
    const reverse = await changeSelection(await diff(true), [
      { startLineNumber: 4, endLineNumber: 4 },
      { startLineNumber: 46, endLineNumber: 46 },
    ], GitIndexAction.unstage);
    expect(reverse.status, await reverse.text()).toBe(200);
    expect(await git('diff', '--cached')).toBe('');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
  });

  it('selects a pure deletion through its new-side boundary', async () => {
    /// @case Two lines are deleted and the following new-side line is selected.
    /// @expect The deletion is staged even though it has no remaining new-side text.
    const modified = original.replace('line 3\nline 4\n', '');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const response = await changeSelection(await diff(false), [
      { startLineNumber: 3, endLineNumber: 3 },
    ]);
    expect(response.status, await response.text()).toBe(200);
    expect(await git('show', ':file.txt')).toBe(modified);
  });

  it.each(['new', 'deleted'] as const)('handles selected lines in a %s file', async (kind) => {
    /// @case Only a subset of a new/deleted file is staged or unstaged, including an EOF marker.
    /// @expect The remaining file stays in the index rather than being accidentally removed.
    const path = 'partial [1] 文件.txt';
    const initial = 'first\nsecond\nthird';
    await writeFile(join(repoPath, path), initial);
    if (kind === 'deleted') {
      await git('add', '--', path);
      await git('commit', '-m', 'File to delete');
      await rm(join(repoPath, path));
      await git('add', '--', path);
      const reverse = await changeSelection(await diff(true, path), [
        { startLineNumber: 1, endLineNumber: 1 },
      ], GitIndexAction.unstage, path);
      expect(reverse.status, await reverse.text()).toBe(200);
      expect(await git('show', `:${path}`)).toBe(initial);
      await git('reset', '--', path);
    }
    if (kind === 'new') {
      const stage = await changeSelection(await diff(false, path), [
        { startLineNumber: 2, endLineNumber: 2 },
      ], GitIndexAction.stage, path);
      expect(stage.status, await stage.text()).toBe(200);
      expect(await git('show', `:${path}`)).toBe('second\n');
      await git('add', '--', path);
      const reverse = await changeSelection(await diff(true, path), [
        { startLineNumber: 2, endLineNumber: 2 },
      ], GitIndexAction.unstage, path);
      expect(reverse.status, await reverse.text()).toBe(200);
      expect(await git('show', `:${path}`)).toBe('first\nthird');
      expect(await readFile(join(repoPath, path), 'utf8')).toBe(initial);
    } else {
      // All deleted lines share the sole new-side boundary and are selected together.
      const response = await changeSelection(await diff(false, path), [
        { startLineNumber: 1, endLineNumber: 1 },
      ], GitIndexAction.stage, path);
      expect(response.status, await response.text()).toBe(200);
      expect(await git('ls-files', '--', path)).toBe('');
    }
  });

  it('rejects stale or unchanged selections without changing the index', async () => {
    /// @case A selection contains no changes, or the file changed after its diff was loaded.
    /// @expect Neither request can stage any content from an unrelated or newer change.
    await writeFile(join(repoPath, 'file.txt'), original.replace('line 3\n', 'changed\n'));
    const displayed = await diff(false);
    const empty = await changeSelection(displayed, [{ startLineNumber: 40, endLineNumber: 42 }]);
    expect(empty.status).toBe(409);
    await writeFile(join(repoPath, 'file.txt'), original.replace('line 3\n', 'newer\n'));
    const stale = await changeSelection(displayed, [{ startLineNumber: 3, endLineNumber: 3 }]);
    expect(stale.status).toBe(409);
    expect(await git('diff', '--cached')).toBe('');
  });

  it.each(['new', 'deleted', 'unborn'] as const)(
    'handles a %s file without touching its working copy', async (kind) => {
      /// @case New/deleted files and a branch without HEAD each expose one complete hunk.
      /// @expect Both operations change only the index, including literal Unicode paths.
      let path = 'file.txt';
      if (kind === 'new') {
        path = 'new [1] 文件.txt';
        await writeFile(join(repoPath, path), 'new file without final newline');
      } else if (kind === 'deleted') {
        await rm(join(repoPath, path));
      } else {
        await git('checkout', '--orphan', 'unborn');
        await git('rm', '--cached', '--', path);
      }
      const displayed = await diff(false, path);
      expect(displayed.indexPatch?.hunks).toHaveLength(1);
      const response = await change({
        path,
        action: GitIndexAction.stage,
        fingerprint: displayed.indexPatch!.fingerprint,
        hunkIndex: 0,
      });
      expect(response.status, await response.text()).toBe(200);
      const staged = await diff(true, path);
      const reverse = await change({
        path,
        action: GitIndexAction.unstage,
        fingerprint: staged.indexPatch!.fingerprint,
        hunkIndex: 0,
      });
      expect(reverse.status, await reverse.text()).toBe(200);
      expect(await git('diff', '--cached')).toBe('');
      if (kind === 'deleted') {
        await expect(readFile(join(repoPath, path))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(await readFile(join(repoPath, path), 'utf8')).toBe(
          kind === 'new' ? 'new file without final newline' : original,
        );
      }
    },
  );

  it('preserves CRLF working files while staging their Git-normalized hunks', async () => {
    /// @case Git uses autocrlf while two separated edits are stored as CRLF on disk.
    /// @expect The index receives LF content for the chosen hunk; disk bytes remain unchanged.
    await git('config', 'core.autocrlf', 'true');
    const modified = original.replace('line 3\n', 'first change\n')
      .replace('line 45\n', 'second change\n').replaceAll('\n', '\r\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const displayed = await diff(false);
    expect(displayed.indexPatch?.hunks).toHaveLength(2);
    const response = await change({
      path: 'file.txt',
      action: GitIndexAction.stage,
      fingerprint: displayed.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(response.status, await response.text()).toBe(200);
    expect(await git('show', ':file.txt')).toBe(original.replace('line 3\n', 'first change\n'));
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
  });

  it('applies patch bytes without corrupting non-UTF-8 context', async () => {
    /// @case A text file contains a Latin-1 byte near a changed line.
    /// @expect Unchanged bytes survive patch generation and application exactly.
    const prefixBytes = Buffer.from([
      99,
      97,
      102,
      233,
      10,
    ]);
    const initial = Buffer.concat([prefixBytes, Buffer.from(original)]);
    await writeFile(join(repoPath, 'file.txt'), initial);
    await git('add', '--', 'file.txt');
    await git('commit', '-m', 'Non-UTF-8 context');
    const modified = Buffer.concat([
      prefixBytes,
      Buffer.from(original.replace('line 3\n', 'changed\n')),
    ]);
    await writeFile(join(repoPath, 'file.txt'), modified);
    const displayed = await diff(false);
    const response = await change({
      path: 'file.txt',
      action: GitIndexAction.stage,
      fingerprint: displayed.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(response.status, await response.text()).toBe(200);
    const indexed = await execFileAsync('git', [
      '-C',
      repoPath,
      'show',
      ':file.txt',
    ], {
      encoding: 'buffer',
      windowsHide: true,
    });
    expect(indexed.stdout).toEqual(modified);
    expect(await readFile(join(repoPath, 'file.txt'))).toEqual(modified);
  });

  it('serializes repeated hunk requests and rejects the stale second request', async () => {
    /// @case Two clicks send the same hunk fingerprint before either response returns.
    /// @expect One application succeeds; the duplicate gets a conflict.
    const modified = original.replace('line 3\n', 'changed\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const displayed = await diff(false);
    const input = {
      path: 'file.txt',
      action: GitIndexAction.stage,
      fingerprint: displayed.indexPatch!.fingerprint,
      hunkIndex: 0,
    };
    const responses = await Promise.all([change(input), change(input)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await git('show', ':file.txt')).toBe(modified);
  });

  it('leaves the staged executable bit intact when unstaging a content hunk', async () => {
    /// @case Both contents and the executable bit are staged, then one content hunk is unstaged.
    /// @expect The selected text is reverted in the index while the staged mode is preserved.
    await writeFile(join(repoPath, 'file.txt'), original.replace('line 3\n', 'changed\n'));
    await git('add', '--', 'file.txt');
    await git('update-index', '--chmod=+x', '--', 'file.txt');
    const displayed = await diff(true);
    const response = await change({
      path: 'file.txt',
      action: GitIndexAction.unstage,
      fingerprint: displayed.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(response.status, await response.text()).toBe(200);
    expect(await git('show', ':file.txt')).toBe(original);
    expect(await git('ls-files', '--stage', '--', 'file.txt')).toMatch(/^100755 /u);
  });

  it('rejects a locked index without changing the working file or staged contents', async () => {
    /// @case Another Git operation owns index.lock when the hunk is applied.
    /// @expect The API reports a lock conflict and neither copy of the file changes.
    const modified = original.replace('line 3\n', 'changed\n');
    await writeFile(join(repoPath, 'file.txt'), modified);
    const displayed = await diff(false);
    const lockPath = (await git('rev-parse', '--path-format=absolute', '--git-path', 'index.lock'))
      .trim();
    await writeFile(lockPath, '');
    const response = await change({
      path: 'file.txt',
      action: GitIndexAction.stage,
      fingerprint: displayed.indexPatch!.fingerprint,
      hunkIndex: 0,
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/index\.lock/u);
    expect(await git('diff', '--cached')).toBe('');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe(modified);
  });

  it('rejects dirty submodule pointers without exposing text hunk actions', async () => {
    /// @case A client forges a hunk request for a dirty local submodule.
    /// @expect No pointer hunk is offered and the dirty-submodule rule rejects the request.
    const source = join(repoPath, 'source');
    await git('init', '-b', 'main', source);
    await writeFile(join(source, 'child.txt'), 'child\n');
    await git('-C', source, 'add', '--', 'child.txt');
    await git(
      '-C',
      source,
      '-c',
      'user.name=Glink Test',
      '-c',
      'user.email=test@glink.local',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'Child',
    );
    await git('-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'vendor/child');
    await git('commit', '-m', 'Submodule');
    await writeFile(join(repoPath, 'vendor/child/child.txt'), 'dirty child\n');
    expect((await diff(false, 'vendor/child')).indexPatch).toBeUndefined();
    const response = await change({
      path: 'vendor/child',
      action: GitIndexAction.stage,
      fingerprint: '0'.repeat(64),
      hunkIndex: 0,
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/子模块/u);
    expect(await git('diff', '--cached')).toBe('');
    expect(await readFile(join(repoPath, 'vendor/child/child.txt'), 'utf8')).toBe('dirty child\n');
  }, 30000);

  it.each(['hunk', 'selection'] as const)(
    'updates the workspace project snapshot after a %s operation', async (kind) => {
    /// @case A workspace project stages only one of its two changed hunks.
    /// @expect The workspace endpoint participates in the normal index transaction and status flow.
      const created = await fetch(`${origin}/api/workspaces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `Hunk workspace ${kind}`, worktreePaths: [repoPath] }),
      });
      expect(created.status).toBe(200);
      const workspace = await created.json() as WorkspaceDocument;
      await writeFile(join(repoPath, 'file.txt'), original.replace('line 3\n', 'changed\n')
        .replace('line 45\n', 'keep unstaged\n'));
      const displayed = await diff(false);
      const response = await fetch(`${origin}/api/workspaces/${workspace.id}/index-${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: workspace.projects[0].id,
          path: 'file.txt',
          action: GitIndexAction.stage,
          fingerprint: displayed.indexPatch!.fingerprint,
          ...(kind === 'hunk'
            ? { hunkIndex: 0 }
            : { ranges: [{ startLineNumber: 3, endLineNumber: 3 }] }),
        }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        projectId: workspace.projects[0].id,
        staged: [{ path: 'file.txt', type: 'M' }],
        unstaged: [{ path: 'file.txt', type: 'M' }],
      });
      expect(await git('show', ':file.txt')).toBe(original.replace('line 3\n', 'changed\n'));
    },
  );
});
