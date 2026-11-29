import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);

describe('Fetch through the HTTP API using temporary local remotes', () => {
  const prefix = join(tmpdir(), 'glink-fetch-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let origin: string;
  let initial: string;
  let originHead: string;
  let upstreamHead: string;

  async function git(path: string, ...args: string[]) {
    const { stdout } = await execFileAsync('git', ['-C', path, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  }

  function fetchRemote(remote?: string) {
    return fetch(`${origin}/api/git/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, remote }),
    });
  }

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    const source = join(directory, 'source');
    repoPath = join(directory, 'client');
    await mkdir(source);
    await git(source, 'init', '-b', 'main');
    await git(source, 'config', 'user.name', 'Glink Test');
    await git(source, 'config', 'user.email', 'test@glink.local');
    await git(source, 'config', 'commit.gpgsign', 'false');
    await writeFile(join(source, 'file.txt'), 'original\n');
    await git(source, 'add', '--', 'file.txt');
    await git(source, 'commit', '-m', 'Initial');
    initial = await git(source, 'rev-parse', 'HEAD');
    for (const remote of ['origin', 'upstream']) {
      await git(directory, 'clone', '--bare', source, join(directory, `${remote}.git`));
    }
    await git(directory, 'clone', join(directory, 'origin.git'), repoPath);
    await git(repoPath, 'remote', 'add', 'upstream', join(directory, 'upstream.git'));
    await git(repoPath, 'fetch', 'upstream');
    for (const remote of ['origin', 'upstream']) {
      await writeFile(join(source, `${remote}.txt`), remote);
      await git(source, 'add', '--', `${remote}.txt`);
      await git(source, 'commit', '-m', `${remote} update`);
      await git(source, 'push', join(directory, `${remote}.git`), 'main');
      const head = await git(source, 'rev-parse', 'HEAD');
      if (remote === 'origin') {
        originHead = head;
      } else {
        upstreamHead = head;
      }
    }
  });

  afterEach(async () => {
    if (!directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary fetch directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
  });

  it('fetches one remote without changing local work', async () => {
    /// @case Both remotes advanced while the client has staged and unstaged local edits.
    /// @expect Fetch updates only the chosen remote, preserving every local change.
    await writeFile(join(repoPath, 'staged.txt'), 'staged\n');
    await git(repoPath, 'add', '--', 'staged.txt');
    await writeFile(join(repoPath, 'file.txt'), 'unstaged\n');
    const status = await git(repoPath, 'status', '--porcelain');
    const staged = await git(repoPath, 'diff', '--cached', '--binary');
    const response = await fetchRemote('origin');
    expect(response.status, await response.text()).toBe(200);
    expect(await git(repoPath, 'rev-parse', 'refs/remotes/origin/main')).toBe(originHead);
    expect(await git(repoPath, 'rev-parse', 'refs/remotes/upstream/main')).toBe(initial);
    expect(await git(repoPath, 'rev-parse', 'HEAD')).toBe(initial);
    expect(await git(repoPath, 'status', '--porcelain')).toBe(status);
    expect(await git(repoPath, 'diff', '--cached', '--binary')).toBe(staged);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('unstaged\n');
  });

  it('fetches every remote from a detached linked worktree', async () => {
    /// @case Fetch All is invoked from a detached linked worktree.
    /// @expect Both remote refs advance; HEAD stays detached at the same commit.
    const linked = join(directory, 'linked');
    await git(repoPath, 'worktree', 'add', '--detach', linked, 'HEAD');
    repoPath = linked;
    const response = await fetchRemote();
    expect(response.status, await response.text()).toBe(200);
    expect(await git(repoPath, 'rev-parse', 'refs/remotes/origin/main')).toBe(originHead);
    expect(await git(repoPath, 'rev-parse', 'refs/remotes/upstream/main')).toBe(upstreamHead);
    expect(await git(repoPath, 'rev-parse', 'HEAD')).toBe(initial);
    expect(await git(repoPath, 'status', '--porcelain')).toBe('');
  });

  it('surfaces a Fetch All failure even if another remote was already updated', async () => {
    /// @case One remote is unavailable and another has a new commit.
    /// @expect Git's failure is reported honestly; local HEAD remains intact.
    await git(repoPath, 'remote', 'set-url', 'upstream', join(directory, 'missing.git'));
    const response = await fetchRemote();
    expect(response.ok).toBe(false);
    expect((await response.json()).error).toMatch(/upstream|missing|fetch/iu);
    expect(await git(repoPath, 'rev-parse', 'refs/remotes/origin/main')).toBe(originHead);
    expect(await git(repoPath, 'rev-parse', 'HEAD')).toBe(initial);
  });
});
