import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);

describe('Read-only worktree modification status through the HTTP API', () => {
  const prefix = join(tmpdir(), 'glink-worktree-modification-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let origin: string;

  async function git(path: string, ...args: string[]) {
    const { stdout } = await execFileAsync('git', [
      '-C',
      path,
      '-c',
      'user.name=Glink Test',
      '-c',
      'user.email=test@glink.local',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ], { encoding: 'utf8', windowsHide: true });
    return stdout.trim();
  }

  async function modification(path = repoPath) {
    const query = new URLSearchParams({ repoPath: path });
    const response = await fetch(`${origin}/api/git/modification?${query}`);
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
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
    repoPath = join(directory, 'repo');
    await mkdir(repoPath);
    await git(repoPath, 'init', '-b', 'main');
    await writeFile(join(repoPath, 'file.txt'), 'original\n');
    await writeFile(join(repoPath, '.gitignore'), 'ignored/\n');
    await git(repoPath, 'add', '.');
    await git(repoPath, 'commit', '-m', 'Initial');
  });

  afterEach(async () => {
    if (!isAbsolute(directory) || !directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary worktree modification directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
  });

  it('does not treat detached HEAD or commits ahead of a remote as modifications', async () => {
    /// @case A clean branch advances beyond its remote, then HEAD is detached.
    /// @expect Neither commit topology nor detached state makes the worktree dirty.
    await git(repoPath, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    await git(repoPath, 'commit', '--allow-empty', '-m', 'Ahead');
    expect(await modification()).toEqual({ modified: false });
    await git(repoPath, 'checkout', '--detach');
    expect(await modification()).toEqual({ modified: false });
  });

  it.each(['staged', 'unstaged', 'untracked'])(
    'reports %s changes without altering them', async (kind) => {
      /// @case A worktree has staged edits, unstaged edits, or an untracked file.
      /// @expect Report it as modified without changing HEAD, the index, or local changes.
      const path = kind === 'untracked' ? 'new.txt' : 'file.txt';
      await writeFile(join(repoPath, path), 'changed\n');
      if (kind === 'staged') {
        await git(repoPath, 'add', '--', path);
      }
      const before = await git(repoPath, 'status', '--porcelain');
      const index = await git(repoPath, 'write-tree');
      const head = await git(repoPath, 'rev-parse', 'HEAD');
      expect(await modification()).toEqual({ modified: true });
      expect(await git(repoPath, 'status', '--porcelain')).toBe(before);
      expect(await git(repoPath, 'write-tree')).toBe(index);
      expect(await git(repoPath, 'rev-parse', 'HEAD')).toBe(head);
    },
  );

  it('ignores ignored files and reports linked worktrees independently', async () => {
    /// @case Main has only ignored files; a detached linked worktree receives an edit.
    /// @expect Only the linked worktree is dirty, and main remains clean.
    const linked = join(directory, 'linked');
    await git(repoPath, 'worktree', 'add', '--detach', linked, 'HEAD');
    await mkdir(join(repoPath, 'ignored'));
    await writeFile(join(repoPath, 'ignored', 'build.txt'), 'ignored\n');
    await writeFile(join(linked, 'file.txt'), 'changed\n');
    expect(await modification()).toEqual({ modified: false });
    expect(await modification(linked)).toEqual({ modified: true });
  });

  it('includes dirty submodules despite the repository ignore setting', async () => {
    /// @case A committed submodule ignores all status changes but contains untracked work.
    /// @expect Its containing worktree still reports uncommitted changes.
    const source = join(directory, 'source');
    await git(directory, 'clone', repoPath, source);
    await git(repoPath, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child');
    await git(repoPath, 'commit', '-m', 'Add child');
    await git(repoPath, 'config', 'submodule.child.ignore', 'all');
    expect(await modification()).toEqual({ modified: false });
    await writeFile(join(repoPath, 'child', 'new.txt'), 'untracked\n');
    expect(await modification()).toEqual({ modified: true });
  });

  it('reports an inaccessible worktree as an error instead of clean', async () => {
    /// @case A worktree disappears before its background status is read.
    /// @expect The endpoint returns an error rather than a misleading clean result.
    const query = new URLSearchParams({ repoPath: join(directory, 'missing') });
    const response = await fetch(`${origin}/api/git/modification?${query}`);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toContain('missing');
  });
});
