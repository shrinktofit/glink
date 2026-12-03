import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execute = promisify(execFile);

describe('Discard unstaged changes over HTTP', { timeout: 20000 }, () => {
  const prefix = join(tmpdir(), 'glink-discard-test-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let origin: string;

  async function git(...args: string[]) {
    const { stdout } = await execute('git', ['-C', repoPath, ...args], { windowsHide: true });
    return stdout.trimEnd();
  }

  function discard(paths: string[]) {
    return fetch(`${origin}/api/git/discard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, paths }),
    });
  }

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    repoPath = join(directory, 'repo');
    await mkdir(repoPath);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Glink Test');
    await git('config', 'user.email', 'test@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await mkdir(join(directory, 'hooks'));
    await git('config', 'core.hooksPath', join(directory, 'hooks'));
    await mkdir(join(repoPath, 'src'));
    await writeFile(join(repoPath, 'src/file.txt'), 'base\n');
    await writeFile(join(repoPath, 'other.txt'), 'other\n');
    await writeFile(join(repoPath, '.gitignore'), '*.ignored\n');
    await git('add', '--all');
    await git('commit', '-m', 'Base');
  });

  afterEach(async () => {
    if (!directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary repository path.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => {
      server.close((error) => error ? reject(error) : fulfill());
    });
    hosting.close();
  });

  it('restores from the index while preserving staged and unrelated changes', async () => {
    /// @case A tracked file has staged and unstaged edits and a different file is modified.
    /// @expect Discard restores the staged version without moving HEAD or touching other edits.
    await writeFile(join(repoPath, 'src/file.txt'), 'staged\n');
    await git('add', '--', 'src/file.txt');
    const staged = await git('diff', '--cached');
    const head = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'src/file.txt'), 'unstaged\n');
    await writeFile(join(repoPath, 'other.txt'), 'keep\n');
    const response = await discard(['src/file.txt']);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await readFile(join(repoPath, 'src/file.txt'), 'utf8')).toBe('staged\n');
    expect(await readFile(join(repoPath, 'other.txt'), 'utf8')).toBe('keep\n');
    expect(await git('diff', '--cached')).toBe(staged);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
  });

  it('restores deleted files and removes only explicitly selected untracked files', async () => {
    /// @case A folder selection includes a deletion and an untracked literal Unicode path.
    /// @expect Restore the deletion; preserve ignored and unselected files.
    await rm(join(repoPath, 'src/file.txt'));
    await writeFile(join(repoPath, 'src/new [1] 文件.txt'), 'discard\n');
    await writeFile(join(repoPath, 'src/new 1 文件.txt'), 'keep\n');
    await writeFile(join(repoPath, 'src/cache.ignored'), 'ignored\n');
    const response = await discard(['src/file.txt', 'src/new [1] 文件.txt']);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await readFile(join(repoPath, 'src/file.txt'), 'utf8')).toBe('base\n');
    await expect(readFile(join(repoPath, 'src/new [1] 文件.txt')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(repoPath, 'src/new 1 文件.txt'), 'utf8')).toBe('keep\n');
    expect(await readFile(join(repoPath, 'src/cache.ignored'), 'utf8')).toBe('ignored\n');
    expect(await git('diff', '--cached')).toBe('');
  });

  it('never broadens a file selection into a folder, repository or pathspec', async () => {
    /// @case A caller supplies a directory, traversal or Git wildcard rather than a listed file.
    /// @expect Refuse the request before changing any selected file.
    await writeFile(join(repoPath, 'src/file.txt'), 'keep\n');
    for (const path of [
      'src',
      '../outside.txt',
      ':/*',
      'src/*',
    ]) {
      expect((await discard(['src/file.txt', path])).status).toBe(409);
      expect(await readFile(join(repoPath, 'src/file.txt'), 'utf8')).toBe('keep\n');
    }
  });

  it('preserves a staged rename and handles an unborn index', async () => {
    /// @case A staged rename has more working edits; a second repository has no HEAD yet.
    /// @expect Restore each index version; preserve the rename and the new staged file.
    await git('mv', 'src/file.txt', 'src/renamed.txt');
    await writeFile(join(repoPath, 'src/renamed.txt'), 'discard\n');
    expect((await discard(['src/renamed.txt'])).status).toBe(200);
    expect(await readFile(join(repoPath, 'src/renamed.txt'), 'utf8')).toBe('base\n');
    expect(await git('diff', '--cached', '--name-status')).toContain('R100');
    repoPath = join(directory, 'unborn');
    await mkdir(repoPath);
    await git('init', '-b', 'main');
    await git('config', 'core.autocrlf', 'false');
    await writeFile(join(repoPath, 'new.txt'), 'staged\n');
    await git('add', '--', 'new.txt');
    await writeFile(join(repoPath, 'new.txt'), 'discard\n');
    expect((await discard(['new.txt'])).status).toBe(200);
    expect(await readFile(join(repoPath, 'new.txt'), 'utf8')).toBe('staged\n');
    expect(await git('show', ':new.txt')).toBe('staged');
  });

  it('refuses nested repositories and replaced directories before any deletion', async () => {
    /// @case An untracked nested Git repo or a directory occupies a selected file path.
    /// @expect Never recurse into it, and keep the rest of the selection unchanged.
    await writeFile(join(repoPath, 'other.txt'), 'keep\n');
    await git('init', join(repoPath, 'nested'));
    await writeFile(join(repoPath, 'nested/keep.txt'), 'nested\n');
    expect((await discard(['other.txt', 'nested/'])).status).toBe(409);
    await rm(join(repoPath, 'src/file.txt'));
    await mkdir(join(repoPath, 'src/file.txt'));
    await writeFile(join(repoPath, 'src/file.txt/keep.txt'), 'directory\n');
    expect((await discard(['other.txt', 'src/file.txt'])).status).toBe(409);
    expect(await readFile(join(repoPath, 'other.txt'), 'utf8')).toBe('keep\n');
    expect(await readFile(join(repoPath, 'nested/keep.txt'), 'utf8')).toBe('nested\n');
    expect(await readFile(join(repoPath, 'src/file.txt/keep.txt'), 'utf8')).toBe('directory\n');
  });

  it('does not follow a junction replacing a parent of a tracked file', async () => {
    /// @case The tracked parent folder is replaced with a junction to a different directory.
    /// @expect Refuse restore through the junction and leave the external target unchanged.
    const outside = join(directory, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'file.txt'), 'outside\n');
    await rm(join(repoPath, 'src'), { recursive: true });
    await symlink(outside, join(repoPath, 'src'), 'junction');
    expect((await discard(['src/file.txt'])).status).toBe(409);
    expect(await readFile(join(outside, 'file.txt'), 'utf8')).toBe('outside\n');
  });

  it('refuses a selection that has since been staged before deleting any new files', async () => {
    /// @case One selected file is now staged while another is still untracked.
    /// @expect Refuse the outdated unstaged selection and preserve both files and the index.
    await writeFile(join(repoPath, 'new.txt'), 'keep\n');
    await writeFile(join(repoPath, 'src/file.txt'), 'staged\n');
    await git('add', '--', 'src/file.txt');
    expect((await discard(['new.txt', 'src/file.txt'])).status).toBe(409);
    expect(await readFile(join(repoPath, 'new.txt'), 'utf8')).toBe('keep\n');
    expect(await git('show', ':src/file.txt')).toBe('staged');
  });
});
