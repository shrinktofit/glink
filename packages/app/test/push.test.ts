import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GitPushUpdateKind,
  type GitPushEvent,
  type GitPushOptions,
  type GitPushResult,
  type GitPushTarget,
} from '@glink/protocol/git';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);

describe('Branch push API with disposable repositories and local remotes', () => {
  const prefix = join(tmpdir(), 'glink-push-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let remotePath: string;
  let origin: string;
  let initial: string;
  let tip: string;
  const target: GitPushTarget = {
    branch: 'feature/topic',
    remote: 'origin',
    remoteBranch: 'review/topic',
  };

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

  function post(path: string, input: object) {
    return fetch(`${origin}/api/git/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  async function options(): Promise<GitPushOptions> {
    const query = new URLSearchParams({ repoPath, branch: target.branch });
    const response = await fetch(`${origin}/api/git/push-options?${query}`);
    expect(response.status).toBe(200);
    return response.json();
  }

  async function push(input: object = {}) {
    const response = await post('push', {
      ...target,
      expectedCommit: tip,
      setUpstream: false,
      ...input,
    });
    expect(response.status).toBe(200);
    return (await response.text()).trim().split('\n')
      .map((line) => JSON.parse(line) as GitPushEvent);
  }

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP server.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    repoPath = join(directory, 'client');
    remotePath = join(directory, 'origin.git');
    await mkdir(repoPath);
    await git(repoPath, 'init', '-b', 'main');
    await writeFile(join(repoPath, 'tracked.txt'), 'original\n');
    await git(repoPath, 'add', '--', 'tracked.txt');
    await git(repoPath, 'commit', '-m', 'Initial');
    initial = await git(repoPath, 'rev-parse', 'HEAD');
    await git(directory, 'clone', '--bare', repoPath, remotePath);
    await git(repoPath, 'remote', 'add', 'origin', remotePath);
    await git(repoPath, 'fetch', 'origin');
    await git(repoPath, 'switch', '-c', target.branch);
    await git(repoPath, 'commit', '--allow-empty', '-m', 'Feature');
    tip = await git(repoPath, 'rev-parse', 'HEAD');
    await git(repoPath, 'switch', 'main');
  });

  afterEach(async () => {
    if (!isAbsolute(directory) || !directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary push path.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
  });

  it('uses Git push configuration independently of the upstream', async () => {
    /// @case A feature tracks origin/main, but pushRemote and a refspec target a fork.
    /// @expect Defaults select the fork destination while preserving the original upstream.
    const backup = join(directory, 'backup.git');
    await git(directory, 'clone', '--bare', remotePath, backup);
    await git(repoPath, 'remote', 'add', 'fork', backup);
    await git(repoPath, 'branch', '--set-upstream-to=origin/main', target.branch);
    await git(repoPath, 'config', `branch.${target.branch}.pushRemote`, 'fork');
    await git(repoPath, 'config', 'remote.fork.push', `refs/heads/${target.branch}:refs/heads/published`);
    const settings = await options();
    expect(settings.defaultRemote).toBe('fork');
    expect(settings.defaultBranch).toBe('published');
    expect(settings.upstream).toEqual({ remote: 'origin', branch: 'main' });
    expect(settings.remotes.find((remote) => remote.name === 'fork')?.pushUrls).toEqual([backup]);
  });

  it('does not guess between multiple unconfigured remotes', async () => {
    /// @case A new branch has one remote, then a second remote without push preferences.
    /// @expect Only the uniquely available remote is preselected; no upstream is invented.
    expect(await options()).toMatchObject({
      defaultRemote: 'origin',
      defaultBranch: target.branch,
    });
    await git(repoPath, 'remote', 'add', 'backup', remotePath);
    const settings = await options();
    expect(settings.defaultRemote).toBeUndefined();
    expect(settings.upstream).toBeUndefined();
  });

  it('previews and pushes another branch from a dirty detached worktree', async () => {
    /// @case A detached linked worktree has staged and unstaged edits and pushes another branch.
    /// @expect Preview changes nothing; push creates only the target branch and requested upstream.
    const linked = join(directory, 'linked');
    await git(repoPath, 'worktree', 'add', '--detach', linked, 'HEAD');
    repoPath = linked;
    await writeFile(join(repoPath, 'staged.txt'), 'staged\n');
    await git(repoPath, 'add', '--', 'staged.txt');
    await writeFile(join(repoPath, 'tracked.txt'), 'unstaged\n');
    const status = await git(repoPath, 'status', '--porcelain');
    const staged = await git(repoPath, 'diff', '--cached', '--binary');
    const preview = await post('push-preview', target);
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect(await preview.json()).toMatchObject({
      commit: tip,
      updates: [{ kind: GitPushUpdateKind.create }],
    });
    expect(await git(remotePath, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
    expect((await options()).upstream).toBeUndefined();
    const events = await push({ setUpstream: true });
    expect(events.at(-1)).toMatchObject({
      result: { commit: tip, updates: [{ kind: GitPushUpdateKind.create }] },
    });
    expect(events.some((event) => 'progress' in event)).toBe(true);
    expect(await git(remotePath, 'rev-parse', `refs/heads/${target.remoteBranch}`)).toBe(tip);
    expect(await git(repoPath, 'rev-parse', `refs/remotes/origin/${target.remoteBranch}`)).toBe(tip);
    expect(await git(repoPath, 'rev-parse', 'HEAD')).toBe(initial);
    expect(await git(repoPath, 'status', '--porcelain')).toBe(status);
    expect(await git(repoPath, 'diff', '--cached', '--binary')).toBe(staged);
    expect(await readFile(join(repoPath, 'tracked.txt'), 'utf8')).toBe('unstaged\n');
    expect((await options()).upstream).toEqual({ remote: 'origin', branch: target.remoteBranch });
  });

  it('preserves an existing upstream unless explicitly replaced', async () => {
    /// @case The branch tracks origin/main and is pushed to another remote branch.
    /// @expect Normal push preserves that binding; an explicit set-upstream push replaces it.
    await git(repoPath, 'branch', '--set-upstream-to=origin/main', target.branch);
    expect((await push()).at(-1)).toHaveProperty('result');
    expect((await options()).upstream).toEqual({ remote: 'origin', branch: 'main' });
    expect((await push({ setUpstream: true })).at(-1)).toMatchObject({
      result: { updates: [{ kind: GitPushUpdateKind.upToDate }] },
    });
    expect((await options()).upstream).toEqual({ remote: 'origin', branch: target.remoteBranch });
  });

  it('counts each destination separately when a remote has multiple push URLs', async () => {
    /// @case Two push URLs contain different ancestors of the local branch.
    /// @expect Preview gives each destination its actual commit count, then both refs update.
    await git(remotePath, 'update-ref', `refs/heads/${target.remoteBranch}`, initial);
    const backup = join(directory, 'backup.git');
    await git(directory, 'clone', '--bare', repoPath, backup);
    await git(backup, 'update-ref', `refs/heads/${target.remoteBranch}`, tip);
    await git(repoPath, 'switch', target.branch);
    await git(repoPath, 'commit', '--allow-empty', '-m', 'Second feature');
    tip = await git(repoPath, 'rev-parse', 'HEAD');
    await git(repoPath, 'remote', 'set-url', '--add', '--push', 'origin', remotePath);
    await git(repoPath, 'remote', 'set-url', '--add', '--push', 'origin', backup);
    const response = await post('push-preview', target);
    const preview = await response.json() as GitPushResult;
    expect(preview.updates.map((update) => update.commits)).toEqual([2, 1]);
    expect((await push()).at(-1)).toHaveProperty('result');
    expect(await git(remotePath, 'rev-parse', `refs/heads/${target.remoteBranch}`)).toBe(tip);
    expect(await git(backup, 'rev-parse', `refs/heads/${target.remoteBranch}`)).toBe(tip);
  });

  it('rejects a non-fast-forward without losing the remote commit', async () => {
    /// @case The destination points to an independent local main commit.
    /// @expect Both preview and execution reject; no force update or upstream binding occurs.
    await git(repoPath, 'commit', '--allow-empty', '-m', 'Independent');
    await git(repoPath, 'push', 'origin', `refs/heads/main:refs/heads/${target.remoteBranch}`);
    const remoteTip = await git(remotePath, 'rev-parse', `refs/heads/${target.remoteBranch}`);
    const response = await post('push-preview', target);
    expect(response.ok).toBe(false);
    expect((await response.json()).error).toMatch(/non-fast-forward|rejected/iu);
    expect((await push({ setUpstream: true })).at(-1)).toHaveProperty('error');
    expect(await git(remotePath, 'rev-parse', `refs/heads/${target.remoteBranch}`)).toBe(remoteTip);
    expect((await options()).upstream).toBeUndefined();
  });

  it('limits pushes despite mirror, tag, auto-upstream, and refspec config', async () => {
    /// @case Config requests mirror pushes, extra tags, automatic upstream, and a forced refspec.
    /// @expect This explicit normal branch push affects only the selected destination.
    await git(repoPath, 'tag', '-a', 'extra-tag', '-m', 'Extra', target.branch);
    await git(repoPath, 'config', 'remote.origin.mirror', 'true');
    await git(repoPath, 'config', 'remote.origin.push', '+refs/heads/*:refs/heads/*');
    await git(repoPath, 'config', 'push.followTags', 'true');
    await git(repoPath, 'config', 'push.autoSetupRemote', 'true');
    const events = await push();
    expect(events.at(-1), JSON.stringify(events)).toHaveProperty('result');
    expect(await git(remotePath, 'for-each-ref', '--format=%(refname)')).toBe(
      `refs/heads/main\nrefs/heads/${target.remoteBranch}`,
    );
    expect((await options()).upstream).toBeUndefined();
  });

  it('requires a new confirmation after the source branch changes', async () => {
    /// @case A branch advances after preview, before the user confirms.
    /// @expect The stale expected commit cannot push any newer commits implicitly.
    expect((await post('push-preview', target)).ok).toBe(true);
    await git(repoPath, 'update-ref', `refs/heads/${target.branch}`, initial, tip);
    const events = await push();
    expect(events.at(-1)).toMatchObject({ error: expect.stringContaining('Local branch changed') });
    expect(await git(remotePath, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  });

  it('rejects invalid destinations and unknown remotes', async () => {
    /// @case A target contains a force refspec, deletion syntax, or an unconfigured remote URL.
    /// @expect Validation rejects each request and the remote keeps only its original branch.
    for (const input of [
      { remoteBranch: '+main:main' },
      { branch: '' },
      { remote: remotePath },
    ]) {
      expect((await post('push-preview', { ...target, ...input })).ok).toBe(false);
    }
    expect(await git(remotePath, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  });
});
