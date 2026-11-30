import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitDiffType, type GitCommitDetail } from '@glink/protocol/git';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);

describe('Commit comparison API with temporary Git snapshots', () => {
  const prefix = join(tmpdir(), 'glink-commit-comparison-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let origin: string;
  let initial: string;
  let middle: string;
  let target: string;
  let sibling: string;

  async function git(...args: string[]) {
    const { stdout } = await execFileAsync('git', ['-C', directory, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  }

  function request(endpoint: string, sha: string, base?: string, path?: string) {
    const query = new URLSearchParams({ repoPath: directory, sha });
    if (base !== undefined) {
      query.set('base', base);
    }
    if (path !== undefined) {
      query.set('path', path);
    }
    return fetch(`${origin}/api/git/${endpoint}?${query}`);
  }

  beforeAll(async () => {
    directory = await mkdtemp(prefix);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Glink fixture');
    await git('config', 'user.email', 'fixture@example.invalid');
    await git('config', 'commit.gpgsign', 'false');
    await writeFile(join(directory, 'old name.txt'), 'unchanged content for rename\n');
    await writeFile(join(directory, 'value.txt'), 'initial\n');
    await git('add', '.');
    await git('commit', '-m', 'Initial');
    initial = await git('rev-parse', 'HEAD');
    await git('mv', 'old name.txt', 'new name.txt');
    await writeFile(join(directory, 'value.txt'), 'middle\n');
    await git('add', '.');
    await git('commit', '-m', 'Middle');
    middle = await git('rev-parse', 'HEAD');
    await git('rm', 'value.txt');
    await writeFile(join(directory, 'added.txt'), 'target\n');
    await git('add', '.');
    await git('commit', '-m', 'Target');
    target = await git('rev-parse', 'HEAD');
    await git('checkout', '-b', 'sibling', initial);
    await writeFile(join(directory, 'sibling.txt'), 'sibling only\n');
    await git('add', '.');
    await git('commit', '-m', 'Sibling');
    sibling = await git('rev-parse', 'HEAD');
    await git('checkout', 'main');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
    if (!isAbsolute(directory) || !directory.startsWith(prefix)) {
      throw new Error('Unexpected comparison fixture path.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  it('compares endpoints across intervening commits and reads renamed, added and deleted blobs',
    async () => {
      /// @case Compare Initial directly to Target, skipping the intermediate rename commit.
      /// @expect Return endpoint changes and correct old/new contents without changing Git state.
      await writeFile(join(directory, 'added.txt'), 'unstaged content\n');
      await writeFile(join(directory, 'pending.txt'), 'staged content\n');
      await git('add', 'pending.txt');
      const before = await git('status', '--porcelain');
      const response = await request('commit-detail', target, initial);
      expect(response.status).toBe(200);
      const detail = await response.json() as GitCommitDetail;
      expect(detail.baseSha).toBe(initial);
      expect(detail.files).toEqual(expect.arrayContaining([
        { path: 'added.txt', type: GitDiffType.added },
        { path: 'value.txt', type: GitDiffType.deleted },
        { path: 'new name.txt', originalPath: 'old name.txt', type: GitDiffType.renamed },
      ]));
      expect(await (await request('commit-diff', target, initial, 'added.txt')).json())
        .toEqual({ original: '', modified: 'target\n' });
      expect(await (await request('commit-diff', target, initial, 'value.txt')).json())
        .toEqual({ original: 'initial\n', modified: '' });
      expect(await (await request('commit-diff', target, initial, 'new name.txt')).json())
        .toEqual({
          original: 'unchanged content for rename\n',
          modified: 'unchanged content for rename\n',
        });
      expect(await git('status', '--porcelain')).toBe(before);
      expect(await git('rev-parse', 'HEAD')).toBe(target);
    });

  it('compares divergent tips directly rather than substituting their merge base', async () => {
    /// @case Two selected commits are on divergent branches of the same repository.
    /// @expect The base-only sibling file appears as deleted in the target snapshot.
    const response = await request('commit-detail', target, sibling);
    const detail = await response.json() as GitCommitDetail;
    expect(detail.files).toContainEqual({ path: 'sibling.txt', type: GitDiffType.deleted });
    expect(await (await request('commit-diff', target, sibling, 'sibling.txt')).json())
      .toEqual({ original: 'sibling only\n', modified: '' });
  });

  it('keeps single-commit and root-commit changes intact', async () => {
    /// @case Read a normal commit and a root commit without specifying another base.
    /// @expect Keep parent-to-commit behavior and show the root's files as additions.
    const normal = await (await request('commit-detail', target)).json() as GitCommitDetail;
    expect(normal.baseSha).toBe(middle);
    expect(normal.files.some((file) => file.type === GitDiffType.renamed)).toBe(false);
    const root = await (await request('commit-detail', initial)).json() as GitCommitDetail;
    expect(root.files.every((file) => file.type === GitDiffType.added)).toBe(true);
    expect(await (await request('commit-diff', initial, undefined, 'value.txt')).json())
      .toEqual({ original: '', modified: 'initial\n' });
  });

  it.each([
    '',
    '--cached',
    'HEAD',
    'not-a-sha',
  ])('rejects invalid comparison base %j', async (base) => {
    /// @case A comparison request supplies a ref or option instead of a full commit SHA.
    /// @expect Reject the input before passing it to Git.
    expect((await request('commit-detail', target, base)).status).toBe(400);
    expect((await request('commit-diff', target, base, 'added.txt')).status).toBe(400);
  });
});
