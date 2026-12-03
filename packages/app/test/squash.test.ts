import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GitOperationEvent, GitSquashPlan } from '@glink/protocol/git';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execute = promisify(execFile);

describe('Squash selected commits through the HTTP API and real Git', { timeout: 30000 }, () => {
  const prefix = join(tmpdir(), 'glink-squash-test-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let origin: string;
  let root: string;
  let first: string;
  let second: string;
  let head: string;

  async function git(...args: string[]) {
    const { stdout } = await execute('git', ['-C', repoPath, ...args], { windowsHide: true });
    return stdout.trimEnd();
  }

  function post(path: string, input: object) {
    return fetch(`${origin}/api/git/squash${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  async function preview(commits = [second, first]): Promise<GitSquashPlan> {
    const response = await post('/preview', { commits });
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  }

  async function squash(plan: GitSquashPlan, message = 'Combined feature\n\nReviewed together') {
    const response = await post('', {
      commits: plan.commits.map((commit) => commit.sha),
      message,
      expected: plan.current,
      fingerprint: plan.fingerprint,
    });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.text()).trim().split('\n')
      .map((line) => JSON.parse(line) as GitOperationEvent);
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
    repoPath = join(directory, 'repo with space\'s');
    await mkdir(repoPath);
    await mkdir(join(directory, 'hooks'));
    await git('init', '-b', 'main');
    await git('config', 'core.hooksPath', join(directory, 'hooks'));
    await git('config', 'user.name', 'Glink Test');
    await git('config', 'user.email', 'test@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await writeFile(join(repoPath, 'file.txt'), 'base\n');
    await git('add', '--all');
    await git('commit', '-m', 'Base');
    root = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'file.txt'), 'first\n');
    await git(
      '-c',
      'user.name=Original Author',
      '-c',
      'user.email=author@glink.local',
      'commit',
      '-am',
      'First feature\n\nFirst details',
    );
    first = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'file.txt'), 'second\n');
    await git('commit', '-am', 'Second feature');
    second = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'later.txt'), 'later\n');
    await git('add', '--all');
    await git('commit', '-m', 'Later change');
    head = await git('rev-parse', 'HEAD');
  });

  afterEach(async () => {
    if (!isAbsolute(directory) || !directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary squash path.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
  });

  it('squashes a middle range in ancestry order and preserves later changes', async () => {
    /// @case Select two middle commits in reverse order with another commit after them.
    /// @expect Preview is read-only; execution preserves the final tree and the oldest author.
    const tree = await git('rev-parse', 'HEAD^{tree}');
    const plan = await preview();
    expect(plan.commits.map((commit) => commit.sha)).toEqual([first, second]);
    expect(plan.following).toBe(1);
    expect(plan.message).toContain('First details');
    expect(plan.message).toContain('Second feature');
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('status', '--porcelain')).toBe('');
    const events = await squash(plan);
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ result: { status: {} } });
    expect(events.at(-1)).not.toHaveProperty('result.error');
    expect(await git('rev-list', '--count', 'HEAD')).toBe('3');
    expect(await git('rev-parse', 'HEAD^{tree}')).toBe(tree);
    expect(await git('log', '-1', '--format=%B', 'HEAD^'))
      .toBe('Combined feature\n\nReviewed together');
    expect(await git('log', '-1', '--format=%an <%ae>', 'HEAD^'))
      .toBe('Original Author <author@glink.local>');
    expect(await git('log', '-1', '--format=%s')).toBe('Later change');
    expect(await git('rev-parse', 'HEAD')).not.toBe(head);
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('leaves other references untouched and retains the old history in reflog', async () => {
    /// @case Another branch and a tag retain old commits, and rebase.updateRefs is enabled.
    /// @expect Only main moves; no backup ref is created and reflog can restore the old history.
    await git('branch', 'other', second);
    await git('tag', 'keep', head);
    await git('config', 'rebase.updateRefs', 'true');
    await git('config', 'rebase.autoSquash', 'true');
    await git('config', 'rebase.autoStash', 'true');
    const names = await git('for-each-ref', '--format=%(refname)');
    const events = await squash(await preview([head, second]));
    expect(events.at(-1), JSON.stringify(events)).not.toHaveProperty('result.error');
    expect(await git('for-each-ref', '--format=%(refname)')).toBe(names);
    expect(await git('rev-parse', 'other')).toBe(second);
    expect(await git('rev-parse', 'keep')).toBe(head);
    expect(await git('reflog', 'show', '--format=%H', 'main')).toContain(head);
    expect(await git('stash', 'list')).toBe('');
    await git('reset', '--hard', head);
    expect(await git('rev-list', '--count', 'HEAD')).toBe('4');
    expect(await readFile(join(repoPath, 'later.txt'), 'utf8')).toBe('later\n');
  });

  it('supports detached HEAD and selecting the root commit', async () => {
    /// @case A detached worktree squashes the root and its child while main retains the old tip.
    /// @expect Keep HEAD detached, preserve the final tree and leave the main branch untouched.
    await git('switch', '--detach', head);
    const tree = await git('rev-parse', 'HEAD^{tree}');
    const events = await squash(await preview([first, root]), 'New root');
    expect(events.at(-1), JSON.stringify(events)).not.toHaveProperty('result.error');
    expect(await git('rev-list', '--count', 'HEAD')).toBe('3');
    expect(await git('log', '--max-parents=0', '--format=%s', 'HEAD')).toBe('New root');
    expect(await git('rev-parse', 'HEAD^{tree}')).toBe(tree);
    expect(await git('rev-parse', 'main')).toBe(head);
    await expect(git('symbolic-ref', '-q', 'HEAD')).rejects.toMatchObject({ code: 1 });
  });

  it('rejects disjoint and off-branch selections without changing the repository', async () => {
    /// @case Selected commits skip a parent, repeat a commit, or belong to a different branch.
    /// @expect Refuse all invalid selections before any history rewrite.
    await git('switch', '-c', 'other', root);
    await writeFile(join(repoPath, 'other.txt'), 'other\n');
    await git('add', '--all');
    await git('commit', '-m', 'Other');
    const other = await git('rev-parse', 'HEAD');
    await git('switch', 'main');
    for (const commits of [[first, head], [first, first], [root, other]]) {
      const response = await post('/preview', { commits });
      expect(response.status, await response.clone().text()).toBe(409);
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect(await git('status', '--porcelain')).toBe('');
    }
  });

  it('rejects a merge anywhere in the history that would be rewritten', async () => {
    /// @case The selected commits are linear but a later merge joins another branch.
    /// @expect Refuse the squash rather than silently flattening that merge.
    await git('switch', '-c', 'side', root);
    await writeFile(join(repoPath, 'side.txt'), 'side\n');
    await git('add', '--all');
    await git('commit', '-m', 'Side');
    await git('switch', 'main');
    await git('merge', '--no-ff', '--no-edit', 'side');
    const before = await git('rev-parse', 'HEAD');
    const response = await post('/preview', { commits: [first, second] });
    expect(response.status, await response.clone().text()).toBe(409);
    expect(await git('rev-parse', 'HEAD')).toBe(before);
    expect(await git('rev-list', '--count', '--merges', 'HEAD')).toBe('1');
  });

  it.each([false, true])('preserves local edits when staged=%s', async (staged) => {
    /// @case A tracked file has staged or unstaged local modifications.
    /// @expect Squash is blocked and neither local edits nor index contents are changed.
    await writeFile(join(repoPath, 'file.txt'), 'keep local\n');
    if (staged) {
      await git('add', '--', 'file.txt');
    }
    const index = await git('diff', '--cached');
    expect((await post('/preview', { commits: [first, second] })).status).toBe(409);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('keep local\n');
    expect(await git('diff', '--cached')).toBe(index);
  });

  it('rejects execution after the checked HEAD changes', async () => {
    /// @case The confirmation was prepared before another commit was made.
    /// @expect Report the stale plan and preserve the newer HEAD and files.
    const plan = await preview();
    await git('commit', '--allow-empty', '-m', 'Newer');
    const newer = await git('rev-parse', 'HEAD');
    const events = await squash(plan);
    expect(events.at(-1), JSON.stringify(events)).toHaveProperty('error');
    expect(await git('rev-parse', 'HEAD')).toBe(newer);
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('preserves untracked files, literal message lines and intentional empty commits', async () => {
    /// @case A squash has a hash-prefixed message, an empty descendant and an unrelated new file.
    /// @expect Keep the exact message, preserve the empty commit and leave untracked data alone.
    await git('commit', '--allow-empty', '-m', 'Intentional empty');
    await writeFile(join(repoPath, 'keep.txt'), 'keep untracked\n');
    const message = '#123 combined\n\n# Keep this line\n\nBody';
    const events = await squash(await preview(), message);
    expect(events.at(-1), JSON.stringify(events)).not.toHaveProperty('result.error');
    expect(await git('rev-list', '--count', 'HEAD')).toBe('4');
    expect(await git('log', '-1', '--format=%B', 'HEAD~2')).toBe(message);
    expect(await git('log', '-1', '--format=%s')).toBe('Intentional empty');
    expect(await readFile(join(repoPath, 'keep.txt'), 'utf8')).toBe('keep untracked\n');
    expect(await git('stash', 'list')).toBe('');
  });

  it('allows a squash whose combined patch is empty', async () => {
    /// @case The second selected commit reverses all changes made by the first.
    /// @expect Keep one combined commit with the requested message rather than dropping the range.
    await git('switch', '-c', 'cancelled', first);
    await writeFile(join(repoPath, 'file.txt'), 'base\n');
    await git('commit', '-am', 'Undo first');
    const undo = await git('rev-parse', 'HEAD');
    const events = await squash(await preview([first, undo]), 'Combined no net change');
    expect(events.at(-1), JSON.stringify(events)).not.toHaveProperty('result.error');
    expect(await git('rev-list', '--count', 'HEAD')).toBe('2');
    expect(await git('log', '-1', '--format=%s')).toBe('Combined no net change');
    expect(await git('diff', 'HEAD^', 'HEAD')).toBe('');
  });

  it('reports a Git hook failure without concealing or replacing the current history', async () => {
    /// @case The repository's own pre-rebase hook rejects the operation.
    /// @expect Surface Git's error, return the actual state and leave HEAD and the index unchanged.
    await writeFile(join(directory, 'hooks/pre-rebase'),
      '#!/bin/sh\necho blocked-by-hook >&2\nexit 1\n');
    const events = await squash(await preview());
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({
      result: { status: { head }, error: expect.stringContaining('blocked-by-hook') },
    });
    expect(await git('status', '--porcelain')).toBe('');
    expect(await git('rev-parse', 'HEAD')).toBe(head);
  });

  it('does not mistake a shallow history boundary for a root commit', async () => {
    /// @case A shallow clone contains the two selected commits but lacks their earlier parent.
    /// @expect Refuse the squash without replacing the missing ancestry with a new root.
    const clone = join(directory, 'shallow');
    await git(
      '-c',
      'protocol.file.allow=always',
      'clone',
      '--no-local',
      '--depth=2',
      repoPath,
      clone,
    );
    repoPath = clone;
    await git('config', 'core.hooksPath', join(directory, 'hooks'));
    expect(await git('rev-parse', '--is-shallow-repository')).toBe('true');
    const response = await post('/preview', { commits: [second, head] });
    expect(response.status, await response.clone().text()).toBe(409);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('status', '--porcelain')).toBe('');
  });
});
