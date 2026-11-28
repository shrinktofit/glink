import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  GitCheckoutIssue,
  gitCheckoutDetachedPath,
  gitCheckoutPlanPath,
  type GitCheckoutPlan,
} from '@glink/protocol/git';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);

describe('Checkout protection and detached checkout over HTTP against real Git', () => {
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  const prefix = join(tmpdir(), 'glink-checkout-');
  let origin: string;
  let repoPath: string;
  let initial: string;

  async function git(...args: string[]) {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  }

  async function plan(target = initial) {
    const response = await fetch(`${origin}${gitCheckoutPlanPath}?${new URLSearchParams({
      repoPath,
      target,
    })}`);
    expect(response.status).toBe(200);
    return response.json() as Promise<GitCheckoutPlan>;
  }

  function checkout(prepared: GitCheckoutPlan, backupBranch?: string) {
    return fetch(`${origin}${gitCheckoutDetachedPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repoPath,
        target: prepared.target,
        expected: prepared.current,
        backupBranch,
      }),
    });
  }

  async function detachedCommit() {
    await git('switch', '--detach');
    await git('commit', '--allow-empty', '-m', 'Detached work');
    return git('rev-parse', 'HEAD');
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
    repoPath = await mkdtemp(prefix);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Glink Test');
    await git('config', 'user.email', 'test@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await writeFile(join(repoPath, 'file.txt'), 'initial\n');
    await git('add', 'file.txt');
    await git('commit', '-m', 'Initial');
    initial = await git('rev-parse', 'HEAD');
  });

  afterEach(async () => {
    if (!repoPath.startsWith(prefix)) {
      throw new Error('Unexpected temporary repository path.');
    }
    await rm(repoPath, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => {
      server.close((error) => error ? reject(error) : fulfill());
    });
    hosting.close();
  });

  it('detaches from a branch at the same commit while retaining the branch', async () => {
    /// @case HEAD is attached to main and the user checks out that same commit detached.
    /// @expect No backup is needed, HEAD becomes detached, and main stays unchanged.
    const prepared = await plan();
    expect(prepared.current).toEqual({ head: initial, branch: 'main' });
    expect(prepared.backupBranch).toBeUndefined();
    const response = await checkout(prepared);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ head: initial });
    await expect(git('symbolic-ref', '-q', 'HEAD')).rejects.toThrow();
    expect(await git('rev-parse', 'main')).toBe(initial);
  });

  it('warns despite an ancestor reference and preserves state during preflight', async () => {
    /// @case A detached commit descends from main but has only HEAD and reflog protection.
    /// @expect Preflight requires a backup without creating a branch or moving HEAD.
    const head = await detachedCommit();
    const before = await git('for-each-ref', '--format=%(refname) %(objectname)');
    const prepared = await plan();
    expect(prepared).toEqual({
      target: initial,
      current: { head },
      backupBranch: `detached-backup-${head.slice(0, 8)}`,
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('for-each-ref', '--format=%(refname) %(objectname)')).toBe(before);
    const response = await checkout(prepared);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.backupRequired },
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
  });

  it.each([
    'branch',
    'annotated tag',
    'remote',
    'custom ref',
  ])('accepts %s protection on a descendant', async (kind) => {
    /// @case A surviving reference points to a descendant of the detached HEAD being left.
    /// @expect Annotated tags and custom refs protect ancestors through reachability.
    const head = await detachedCommit();
    await git('commit', '--allow-empty', '-m', 'Descendant');
    const descendant = await git('rev-parse', 'HEAD');
    if (kind === 'annotated tag') {
      await git('tag', '-a', 'saved', '-m', 'Saved', descendant);
    } else {
      const name = kind === 'branch'
        ? 'refs/heads/saved'
        : kind === 'remote' ? 'refs/remotes/origin/saved' : 'refs/glink/saved';
      await git('update-ref', name, descendant);
    }
    await git('switch', '--detach', head);
    expect((await plan()).backupBranch).toBeUndefined();
  });

  it('keeps commits protected by the destination or another worktree HEAD', async () => {
    /// @case The destination contains Y through a merge's second parent, or another HEAD retains Y.
    /// @expect Neither checkout abandons Y, even when Y has no branch or tag reference.
    const head = await detachedCommit();
    const tree = await git('rev-parse', 'HEAD^{tree}');
    const merged = await git('commit-tree', tree, '-p', initial, '-p', head, '-m', 'Merged');
    expect((await plan(merged)).backupBranch).toBeUndefined();
    expect((await plan(head)).backupBranch).toBeUndefined();
    await git('worktree', 'add', '--detach', join(repoPath, 'linked'), head);
    expect((await plan()).backupBranch).toBeUndefined();
  });

  it('retries a suggested name taken after preflight without overwriting branches', async () => {
    /// @case The base name is occupied, then the suggested -2 name is taken after preflight.
    /// @expect Report the collision; retrying -3 backs up Y and then detaches at X.
    const head = await detachedCommit();
    const base = `detached-backup-${head.slice(0, 8)}`;
    await git('branch', base, initial);
    const prepared = await plan();
    expect(prepared.backupBranch).toBe(`${base}-2`);
    await git('branch', `${base}-2`, initial);
    const failed = await checkout(prepared, prepared.backupBranch);
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.branchExists },
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    const success = await checkout(prepared, `${base}-3`);
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({ head: initial, backupBranch: `${base}-3` });
    expect(await git('rev-parse', `${base}-3`)).toBe(head);
    expect(await git('rev-parse', `${base}-2`)).toBe(initial);
    await expect(git('symbolic-ref', '-q', 'HEAD')).rejects.toThrow();
  });

  it.each([
    'bad name',
    '@{-1}',
    'HEAD',
    '-bad',
    '',
  ])('rejects the literal backup name %j before checkout', async (name) => {
    /// @case The user enters an invalid literal branch name or checkout shorthand.
    /// @expect Inline validation can be shown and HEAD and references remain unchanged.
    const head = await detachedCommit();
    const response = await checkout(await plan(), name);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.invalidBranchName },
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  });

  it('reports hierarchical name conflicts without modifying existing branches', async () => {
    /// @case An existing branch foo prevents creation of foo/backup.
    /// @expect Report a branch-name conflict and leave HEAD and foo intact.
    const head = await detachedCommit();
    await git('branch', 'foo', initial);
    const response = await checkout(await plan(), 'foo/backup');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.branchNameConflict },
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('rev-parse', 'foo')).toBe(initial);
  });

  it('treats an existing symbolic backup name as occupied without writing its target', async () => {
    /// @case A dangling symbolic branch takes the suggested name before confirmation.
    /// @expect Show a name collision without following that ref or changing HEAD.
    const head = await detachedCommit();
    const prepared = await plan();
    await git('symbolic-ref', `refs/heads/${prepared.backupBranch}`, 'refs/heads/missing');
    const response = await checkout(prepared, prepared.backupBranch);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.branchExists },
    });
    expect(await git('symbolic-ref', `refs/heads/${prepared.backupBranch}`))
      .toBe('refs/heads/missing');
    await expect(git('show-ref', '--verify', '--quiet', 'refs/heads/missing')).rejects.toThrow();
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect((await plan()).backupBranch).toBe(`${prepared.backupBranch}-2`);
  });

  it('retains the backup and local edits when tracked changes block checkout', async () => {
    /// @case A detached commit changes a tracked file; newer unstaged edits would be overwritten.
    /// @expect Keep the backup, old HEAD, index and working content without entering a merge.
    await git('switch', '--detach');
    await writeFile(join(repoPath, 'file.txt'), 'committed\n');
    await git('commit', '-am', 'Detached change');
    const prepared = await plan();
    await writeFile(join(repoPath, 'file.txt'), 'local edit\n');
    const index = await readFile(join(repoPath, '.git', 'index'));
    const response = await checkout(prepared, prepared.backupBranch);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ checkout: {
      issue: GitCheckoutIssue.failed,
      backupBranch: prepared.backupBranch,
    } });
    expect(await git('rev-parse', 'HEAD')).toBe(prepared.current.head);
    expect(await git('rev-parse', prepared.backupBranch!)).toBe(prepared.current.head);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('local edit\n');
    expect(await readFile(join(repoPath, '.git', 'index'))).toEqual(index);
    expect(await git('ls-files', '--unmerged')).toBe('');
  });

  it('carries nonconflicting local edits across checkout', async () => {
    /// @case Two commits have the same tree, with additional local changes in the working copy.
    /// @expect Checkout succeeds and retains the local changes and original branch tip.
    await git('commit', '--allow-empty', '-m', 'Second');
    const branch = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'file.txt'), 'keep local\n');
    expect((await checkout(await plan())).status).toBe(200);
    expect(await git('rev-parse', 'main')).toBe(branch);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('keep local\n');
  });

  it.each([false, true])('preserves a colliding local file (ignored=%s)', async (ignored) => {
    /// @case The target tracks a path occupied by a local untracked or ignored file.
    /// @expect Refuse checkout and preserve that file rather than overwrite it.
    await writeFile(join(repoPath, 'collision.txt'), 'tracked\n');
    await git('add', 'collision.txt');
    await git('commit', '-m', 'Track collision');
    const target = await git('rev-parse', 'HEAD');
    await git('switch', '--detach', initial);
    if (ignored) {
      await writeFile(join(repoPath, '.gitignore'), 'collision.txt\n');
    }
    await writeFile(join(repoPath, 'collision.txt'), 'local\n');
    const response = await checkout(await plan(target));
    expect(response.status).toBe(409);
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
    expect(await readFile(join(repoPath, 'collision.txt'), 'utf8')).toBe('local\n');
  });

  it('rejects a stale source when only the branch changed at the same SHA', async () => {
    /// @case Another client attaches HEAD to a new branch while the backup dialog is open.
    /// @expect Stop before creating the requested backup or performing checkout.
    const head = await detachedCommit();
    const prepared = await plan();
    await git('switch', '-c', 'external');
    const response = await checkout(prepared, prepared.backupBranch);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.stateChanged },
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('symbolic-ref', '--short', 'HEAD')).toBe('external');
    const branches = await git('for-each-ref', '--format=%(refname)', 'refs/heads/');
    expect(branches).not.toContain('detached-backup-');
  });

  it('rechecks protection if a reference disappears after preflight', async () => {
    /// @case A safe detached HEAD loses its only branch reference before execution.
    /// @expect Require a backup instead of trusting the old preflight result.
    const head = await detachedCommit();
    await git('branch', 'saved');
    const prepared = await plan();
    expect(prepared.backupBranch).toBeUndefined();
    await git('branch', '-D', 'saved');
    const response = await checkout(prepared);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      checkout: { issue: GitCheckoutIssue.backupRequired },
    });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
  });

  it('blocks an in-progress operation before creating a backup', async () => {
    /// @case A merge operation is started after the backup preflight.
    /// @expect Explain the existing operation and leave HEAD and backup refs untouched.
    const head = await detachedCommit();
    const prepared = await plan();
    await writeFile(join(repoPath, '.git', 'MERGE_HEAD'), `${initial}\n`);
    const response = await checkout(prepared, prepared.backupBranch);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ checkout: { issue: GitCheckoutIssue.blocked } });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    const branches = await git('for-each-ref', '--format=%(refname)', 'refs/heads/');
    expect(branches).not.toContain('detached-backup-');
  });

  it('checks out the selected linked worktree without moving the main worktree HEAD', async () => {
    /// @case A linked worktree has detached commits while main remains on its branch.
    /// @expect Back up and switch only the selected worktree, sharing the backup branch normally.
    const mainPath = repoPath;
    const linked = join(mainPath, 'linked');
    await git('worktree', 'add', '--detach', linked, initial);
    repoPath = linked;
    try {
      await git('commit', '--allow-empty', '-m', 'Linked work');
      const head = await git('rev-parse', 'HEAD');
      const prepared = await plan();
      const backup = prepared.backupBranch!;
      const response = await checkout(prepared, backup);
      expect(response.status).toBe(200);
      expect(await git('rev-parse', 'HEAD')).toBe(initial);
      expect(await git('rev-parse', backup)).toBe(head);
    } finally {
      repoPath = mainPath;
    }
    expect(await git('symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
  });

  it('leaves submodule HEADs unchanged even when recursive checkout is configured', async () => {
    /// @case The parent moves to an older gitlink while the child has detached work.
    /// @expect Switch the parent alone and preserve the child's HEAD and working copy.
    const source = join(repoPath, 'source');
    const identity = [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@glink.local',
      '-c',
      'commit.gpgsign=false',
    ];
    await execFileAsync('git', [
      'init',
      '-b',
      'main',
      source,
    ], { windowsHide: true });
    await execFileAsync('git', [
      '-C',
      source,
      ...identity,
      'commit',
      '--allow-empty',
      '-m',
      'Child initial',
    ], { windowsHide: true });
    await git('-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'library');
    await git('commit', '-am', 'Add library');
    const parentBefore = await git('rev-parse', 'HEAD');
    await git('-C', 'library', 'switch', '--detach');
    await git('-C', 'library', ...identity, 'commit', '--allow-empty', '-m', 'Child work');
    const childHead = await git('-C', 'library', 'rev-parse', 'HEAD');
    await git('add', 'library');
    await git('commit', '-m', 'Advance library');
    await git('config', 'submodule.recurse', 'true');
    const response = await checkout(await plan(parentBefore));
    expect(response.status).toBe(200);
    expect(await git('rev-parse', 'HEAD')).toBe(parentBefore);
    expect(await git('-C', 'library', 'rev-parse', 'HEAD')).toBe(childHead);
  });
});
