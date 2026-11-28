import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  branchDeletionPath,
  BranchDeletionCheck,
  gitCheckoutPlanPath,
  gitCheckoutDetachedPath,
  PreflightState,
  type BranchDeletionEvent,
  type BranchDeletionPlan,
  type GitCheckoutPlan,
} from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createTestGitHostingService,
  createTestWorkspaceRequestHandler,
} from './fixtures/http-api.ts';

const execute = promisify(execFile);
const prefix = join(tmpdir(), 'glink-branch-deletion-');

describe('Protected local branch deletion through HTTP in temporary repositories', () => {
  let directory: string;
  let repoPath: string;
  let origin: string;
  let server: Server;
  let hosting: ReturnType<typeof createTestGitHostingService>;

  async function git(...args: string[]) {
    const { stdout } = await execute('git', ['-C', repoPath, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  }

  function post(path: string, input: unknown) {
    return fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async function preflight(branch = 'topic', path = repoPath) {
    const response = await post(`${branchDeletionPath}/preflight`, { repoPath: path, branch });
    expect(response.status).toBe(200);
    const events = (await response.text()).trim().split('\n')
      .map((line) => JSON.parse(line) as BranchDeletionEvent);
    const completed = events.find((event) => 'plan' in event);
    expect(completed).toBeDefined();
    return { plan: (completed as { plan: BranchDeletionPlan }).plan, events };
  }

  function remove(plan: BranchDeletionPlan) {
    return post(`${branchDeletionPath}/execute`, { token: plan.token });
  }

  async function createMissingWorktree(branch?: string) {
    const linked = join(directory, 'missing-worktree');
    await git(
      'worktree',
      'add',
      '--lock',
      '--reason',
      'initializing',
      ...(branch ? [] : ['--detach']),
      linked,
      branch ?? 'main',
    );
    if (!resolve(linked).startsWith(resolve(prefix))) {
      throw new Error('Unexpected temporary worktree directory.');
    }
    await rm(linked, { recursive: true, force: true });
    return linked;
  }

  async function configureMissingUpstream() {
    await git('remote', 'add', 'origin', repoPath);
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    await git('branch', '--set-upstream-to=origin/topic', 'topic');
    await git('update-ref', '-d', 'refs/remotes/origin/topic');
  }

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    repoPath = join(directory, 'repository');
    await mkdir(repoPath);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Glink Test');
    await git('config', 'user.email', 'test@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('commit', '--allow-empty', '-m', 'Initial');
    await git('branch', 'topic');
    hosting = createTestGitHostingService();
    server = createServer(await createTestWorkspaceRequestHandler({
      glinkHome: join(directory, 'home'),
      gitHosting: hosting,
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP test server.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((fulfill, reject) => {
      server.close((error) => error ? reject(error) : fulfill());
    });
    hosting.close();
    if (!resolve(directory).startsWith(resolve(prefix))) {
      throw new Error('Unexpected temporary directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  it('safely deletes a merged local branch while preserving dirty files', async () => {
    /// @case An unused branch is contained by main, and the worktree has an untracked file.
    /// @expect Preflight is read-only; deletion affects only the branch and consumes its token.
    await writeFile(join(repoPath, 'keep.txt'), 'keep');
    const before = await git('show-ref');
    const { plan, events } = await preflight();
    expect(await git('show-ref')).toBe(before);
    expect(plan.token).toBeTruthy();
    expect(plan.retainingRefs).toContain('refs/heads/main');
    expect(plan.checks.every((check) => check.state === PreflightState.ok)).toBe(true);
    expect(events.filter((event) => 'progress' in event)).toHaveLength(8);
    expect((await remove(plan)).status).toBe(200);
    await expect(git('show-ref', '--verify', 'refs/heads/topic')).rejects.toThrow();
    expect(await git('symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(await readFile(join(repoPath, 'keep.txt'), 'utf8')).toBe('keep');
    expect((await remove(plan)).status).toBe(409);
  });

  it('blocks branches checked out in the current or another worktree', async () => {
    /// @case main is current and topic is checked out in a linked worktree.
    /// @expect Both deletion plans are blocked and identify the occupying worktree.
    const linked = join(directory, 'linked');
    await git('worktree', 'add', linked, 'topic');
    for (const [branch, path] of [['main', repoPath], ['topic', linked]]) {
      const { plan } = await preflight(branch);
      expect(plan.token).toBeUndefined();
      expect(plan.checks.find((check) => check.id === BranchDeletionCheck.worktrees))
        .toMatchObject({
          state: PreflightState.error,
          detail: expect.stringContaining(path.replaceAll('\\', '/')),
        });
    }
  });

  it('allows an unrelated unavailable worktree and preserves its locked registration', async () => {
    /// @case Git lists a locked, detached worktree whose directory is unavailable.
    /// @expect An unused merged branch can be deleted without accessing or pruning that worktree.
    await createMissingWorktree();
    const listing = await git('worktree', 'list', '--porcelain');
    expect(listing).toContain('locked initializing');
    const { plan } = await preflight();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.worktrees))
      .toMatchObject({ state: PreflightState.ok });
    expect(plan.token).toBeTruthy();
    expect((await remove(plan)).status).toBe(200);
    expect(await git('worktree', 'list', '--porcelain')).toBe(listing);
  });

  it('keeps protecting a branch registered in an unavailable worktree', async () => {
    /// @case The unavailable locked worktree is registered as checking out the target branch.
    /// @expect Git's registration still blocks deletion and identifies the occupying worktree.
    const linked = await createMissingWorktree('topic');
    const { plan } = await preflight();
    const check = plan.checks.find((entry) => entry.id === BranchDeletionCheck.worktrees)!;
    expect(check.state).toBe(PreflightState.error);
    expect(check.detail).toContain('分支正被以下工作树使用');
    expect(check.detail).toContain(linked.replaceAll('\\', '/'));
    expect(plan.token).toBeUndefined();
  });

  it('allows a retained branch with a missing upstream', async () => {
    /// @case A merged branch still names an upstream that has been pruned.
    /// @expect Its surviving references permit deletion without repairing upstream configuration.
    await configureMissingUpstream();
    const { plan } = await preflight();
    expect(plan.token).toBeTruthy();
    expect((await remove(plan)).status).toBe(200);
    await expect(git('show-ref', '--verify', 'refs/heads/topic')).rejects.toThrow();
    expect(await git('config', '--get', 'remote.origin.url')).toBe(repoPath);
  });

  it('deletes a tag-retained branch independently of HEAD and a missing upstream', async () => {
    /// @case A tag retains topic's unique commit; HEAD does not contain it and upstream is gone.
    /// @expect The retained history permits deletion while HEAD and the tag stay unchanged.
    await configureMissingUpstream();
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Unmerged topic');
    await git('tag', 'retained');
    const tip = await git('rev-parse', 'topic');
    await git('switch', 'main');
    const head = await git('rev-parse', 'HEAD');
    const { plan } = await preflight();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.commits)?.state)
      .toBe(PreflightState.ok);
    expect(plan.token).toBeTruthy();
    expect((await remove(plan)).status).toBe(200);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('rev-parse', 'refs/tags/retained')).toBe(tip);
    await expect(git('show-ref', '--verify', 'refs/heads/topic')).rejects.toThrow();
  });

  it('keeps confirmation valid if an unrelated upstream reappears', async () => {
    /// @case main retains topic, then a missing upstream returns before confirmation.
    /// @expect Deletion succeeds because upstream is not part of the repository-wide safety rule.
    await configureMissingUpstream();
    const { plan } = await preflight();
    expect(plan.token).toBeTruthy();
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    expect((await remove(plan)).status).toBe(200);
    expect(await git('rev-parse', 'refs/remotes/origin/topic')).toBe(plan.commit);
  });

  it('rechecks retaining references after a concurrent amend in another worktree', async () => {
    /// @case main is the sole retaining branch, and an amend replaces it in another worktree.
    /// @expect Deletion waits for amend, then detects the lost protection and preserves topic.
    await git('switch', '--detach');
    const linked = join(directory, 'linked');
    await git('worktree', 'add', linked, 'main');
    const { plan } = await preflight();
    expect(plan.token).toBeTruthy();
    await writeFile(join(linked, 'file.txt'), 'amended root\n');
    await git('-C', linked, 'add', 'file.txt');

    const hooks = join(directory, 'hooks');
    const marker = join(directory, 'commit-started');
    const release = join(directory, 'commit-release');
    const script = join(directory, 'pause-commit.ts');
    await mkdir(hooks);
    await writeFile(script, `
      import { existsSync, writeFileSync } from 'node:fs';
      const [marker, release] = process.argv.slice(2);
      writeFileSync(marker, 'started');
      const deadline = Date.now() + 10000;
      while (!existsSync(release)) {
        if (Date.now() > deadline) throw new Error('Timed out waiting for commit release');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    `);
    const command = [
      process.execPath,
      script,
      marker,
      release,
    ]
      .map((path) => `"${path.replaceAll('\\', '/')}"`).join(' ');
    await writeFile(join(hooks, 'pre-commit'), `#!/bin/sh\nexec ${command}\n`, { mode: 0o755 });
    await git('config', 'core.hooksPath', hooks);

    const pendingCommit = post('/api/git/commit', {
      repoPath: linked,
      message: 'Replace root commit',
      amend: true,
    });
    let pendingDeletion: Promise<Response> | undefined;
    let deleted = false;
    try {
      await expect.poll(() => existsSync(marker), { timeout: 5000 }).toBe(true);
      const received = once(server, 'request');
      pendingDeletion = remove(plan).then((response) => {
        deleted = true;
        return response;
      });
      await received;
      await setTimeout(500);
      expect(deleted).toBe(false);
      await writeFile(release, 'release');
      expect((await pendingCommit).status).toBe(200);
      expect((await pendingDeletion).status).toBe(409);
      expect(await git('rev-parse', 'topic')).toBe(plan.commit);
      expect(await git('rev-parse', 'main')).not.toBe(plan.commit);
    } finally {
      await writeFile(release, 'release');
      await Promise.allSettled([pendingCommit, pendingDeletion]);
    }
  }, 20000);

  it('warns about unretained commits and permits confirmed deletion', async () => {
    /// @case topic owns a unique commit, and HEAD is detached at that same commit.
    /// @expect The user can acknowledge the warning and delete the branch without moving HEAD.
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Unique');
    await git('switch', '--detach');
    const { plan } = await preflight();
    expect(plan.token).toBeTruthy();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.commits)?.state)
      .toBe(PreflightState.warn);
    expect(await git('rev-parse', 'topic')).toBe(plan.commit);
    expect((await remove(plan)).status).toBe(200);
    expect(await git('rev-parse', 'HEAD')).toBe(plan.commit);
    await expect(git('show-ref', '--verify', 'refs/heads/topic')).rejects.toThrow();
  });

  it('lets the user discard the sole backup branch created for a detached commit', async () => {
    /// @case Protected checkout creates a backup branch for otherwise-unreferenced detached work.
    /// @expect A warning permits confirmed deletion of that backup without recreating it.
    const initial = await git('rev-parse', 'main');
    await git('switch', '--detach');
    await git('commit', '--allow-empty', '-m', 'Detached work');
    const detached = await git('rev-parse', 'HEAD');
    const response = await fetch(`${origin}${gitCheckoutPlanPath}?${new URLSearchParams({
      repoPath,
      target: initial,
    })}`);
    expect(response.status).toBe(200);
    const checkout = await response.json() as GitCheckoutPlan;
    expect(checkout.backupBranch).toBeTruthy();
    expect((await post(gitCheckoutDetachedPath, {
      repoPath,
      target: initial,
      expected: checkout.current,
      backupBranch: checkout.backupBranch,
    })).status).toBe(200);
    expect(await git('rev-parse', checkout.backupBranch!)).toBe(detached);
    const { plan } = await preflight(checkout.backupBranch);
    expect(plan.retainingRefs).toEqual([]);
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.commits))
      .toMatchObject({ state: PreflightState.warn });
    expect(plan.token).toBeTruthy();
    expect((await remove(plan)).status).toBe(200);
    expect(await git('for-each-ref', '--format=%(refname)', 'refs/heads/'))
      .toBe('refs/heads/main\nrefs/heads/topic');
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
  });

  it('requires fresh warning confirmation after losing the last retaining reference', async () => {
    /// @case A safe confirmation exists, but its sole retaining branch disappears before execution.
    /// @expect The old token is rejected; a new warning plan can be explicitly confirmed.
    await git('switch', '--detach');
    const { plan } = await preflight();
    await git('branch', '-D', 'main');
    const rejected = await remove(plan);
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error).toContain('重新检查并确认');
    expect(await git('rev-parse', 'topic')).toBe(plan.commit);
    const warning = (await preflight()).plan;
    expect(warning.token).toBeTruthy();
    expect(warning.token).not.toBe(plan.token);
    expect(warning.checks.find((check) => check.id === BranchDeletionCheck.commits)?.state)
      .toBe(PreflightState.warn);
    expect((await remove(warning)).status).toBe(200);
    await expect(git('show-ref', '--verify', 'refs/heads/topic')).rejects.toThrow();
  });

  it('allows a retained branch even when its upstream predates its tip', async () => {
    /// @case topic is merged into main but its configured upstream still predates its tip.
    /// @expect Retention by main permits deletion independently of the configured upstream.
    await git('branch', 'upstream');
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Topic');
    await git('branch', '--set-upstream-to=upstream', 'topic');
    await git('switch', 'main');
    await git('merge', '--ff-only', 'topic');
    const { plan } = await preflight();
    expect(plan.retainingRefs).toContain('refs/heads/main');
    expect(plan.token).toBeTruthy();
    expect((await remove(plan)).status).toBe(200);
    await expect(git('show-ref', '--verify', 'refs/heads/topic')).rejects.toThrow();
  });

  it('accepts commits retained by a tag and keeps remote-tracking branches', async () => {
    /// @case HEAD is detached at topic, while a tag and a remote-tracking ref retain the commit.
    /// @expect Local deletion succeeds without modifying the tag, remote refs, or HEAD.
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Topic');
    const head = await git('rev-parse', 'HEAD');
    await git('tag', '-a', 'retained', '-m', 'Retained');
    await git('update-ref', 'refs/remotes/origin/topic', head);
    await git('switch', '--detach');
    const { plan } = await preflight();
    expect(plan.token).toBeTruthy();
    expect(plan.retainingRefs).toEqual(['refs/remotes/origin/topic', 'refs/tags/retained']);
    expect((await remove(plan)).status).toBe(200);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('rev-parse', 'refs/remotes/origin/topic')).toBe(head);
    expect(await git('rev-parse', 'refs/tags/retained^{commit}')).toBe(head);
  });

  it('gives the same retention decision from worktrees at different HEADs', async () => {
    /// @case A retained topic has not been merged into main; a linked worktree sits at topic.
    /// @expect Either entry point permits deletion, and neither HEAD or remaining branch moves.
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Retained topic');
    const tip = await git('rev-parse', 'HEAD');
    await git('branch', 'keeper');
    await git('switch', 'main');
    const main = await git('rev-parse', 'HEAD');
    const linked = join(directory, 'detached');
    await git('worktree', 'add', '--detach', linked, 'topic');
    const fromMain = (await preflight()).plan;
    const fromLinked = (await preflight('topic', linked)).plan;
    expect(fromMain.token).toBeTruthy();
    expect(fromLinked.token).toBeTruthy();
    expect(fromMain.retainingRefs).toEqual(['refs/heads/keeper']);
    expect(fromLinked.retainingRefs).toEqual(fromMain.retainingRefs);
    expect((await remove(fromMain)).status).toBe(200);
    expect(await git('rev-parse', 'HEAD')).toBe(main);
    expect(await git('-C', linked, 'rev-parse', 'HEAD')).toBe(tip);
    expect(await git('rev-parse', 'keeper')).toBe(tip);
    expect((await remove(fromLinked)).status).toBe(409);
  });

  it.each(['binding', 'baseline'] as const)('protects disabled projects using %s', async (use) => {
    /// @case A disabled project in a linked worktree names topic as its association or baseline.
    /// @expect The shared repository is recognized and the workspace/project/use are reported.
    const linked = join(directory, 'linked');
    await git('worktree', 'add', '--detach', linked, 'main');
    const response = await post('/api/workspaces', {
      name: 'Test workspace',
      worktreePaths: [linked],
    });
    expect(response.status).toBe(200);
    const document = await response.json() as WorkspaceDocument;
    const project = document.projects[0];
    const updated = await fetch(`${origin}/api/workspaces/${document.id}/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...project,
        dependencyIds: [],
        binding: use === 'binding'
          ? { kind: 'branch', revision: 'refs/heads/topic' }
          : project.binding,
        baseline: use === 'baseline'
          ? { commit: project.baseline!.commit, ref: 'refs/heads/topic' }
          : project.baseline,
      }),
    });
    expect(updated.status).toBe(200);
    const disabled = await post(`/api/workspaces/${document.id}/projects/${project.id}/enabled`, {
      enabled: false,
      confirmDisable: true,
    });
    expect(disabled.status).toBe(200);
    const { plan } = await preflight();
    expect(plan.token).toBeUndefined();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.workspaces))
      .toMatchObject({
        state: PreflightState.error,
        detail: expect.stringContaining('Test workspace'),
      });
  });

  it('rejects stale confirmations after the branch moves or becomes checked out', async () => {
    /// @case A confirmation is issued, then another Git operation moves or checks out the branch.
    /// @expect Execution fails without deleting the branch and requires a fresh preflight.
    const { plan } = await preflight();
    await git('commit', '--allow-empty', '-m', 'Later');
    const head = await git('rev-parse', 'HEAD');
    await git('branch', '-f', 'topic', head);
    expect((await remove(plan)).status).toBe(409);
    expect(await git('rev-parse', 'topic')).toBe(head);
    const next = await preflight();
    await git('switch', 'topic');
    expect((await remove(next.plan)).status).toBe(409);
    expect(await git('rev-parse', 'topic')).toBe(head);
  });

  it('distinguishes identically named branches in separate repositories', async () => {
    /// @case A workspace project in another repository is associated with a branch named topic.
    /// @expect Its association and baseline do not block deletion in this repository.
    const other = join(directory, 'other');
    await git('clone', '--no-hardlinks', repoPath, other);
    await git('-C', other, 'switch', '-c', 'topic');
    const response = await post('/api/workspaces', {
      name: 'Other repository',
      worktreePaths: [other],
    });
    expect(response.status).toBe(200);
    const { plan } = await preflight();
    expect(plan.token).toBeTruthy();
    expect((await remove(plan)).status).toBe(200);
    expect(await git('-C', other, 'symbolic-ref', '--short', 'HEAD')).toBe('topic');
  });

  it('keeps confirmation valid when HEAD advances and still retains the branch', async () => {
    /// @case topic stays unchanged, but main receives a descendant commit after preflight.
    /// @expect Deletion succeeds because the branch remains protected by main.
    const { plan } = await preflight();
    await git('commit', '--allow-empty', '-m', 'Later');
    const head = await git('rev-parse', 'HEAD');
    expect((await remove(plan)).status).toBe(200);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
  });

  it('blocks deletion if a registered workspace cannot be read', async () => {
    /// @case A workspace document is corrupt, so its references cannot be verified.
    /// @expect Preflight reports the error instead of treating the workspace as unreferenced.
    const response = await post('/api/workspaces', {
      name: 'Unreadable',
      worktreePaths: [repoPath],
    });
    const document = await response.json() as WorkspaceDocument;
    await writeFile(join(directory, 'home', 'workspaces', `${document.id}.glink-workspace.yaml`), 'invalid');
    const { plan } = await preflight();
    expect(plan.token).toBeUndefined();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.workspaces)?.state)
      .toBe(PreflightState.error);
    expect(await git('rev-parse', 'topic')).toBe(plan.commit);
  });

  it('rechecks retaining refs and workspace references immediately before execution', async () => {
    /// @case A retaining branch is removed, or a workspace newly references the deletion target.
    /// @expect Both late changes prevent deletion and preserve the original branch.
    await git('switch', '--detach');
    const { plan } = await preflight();
    await git('branch', '-D', 'main');
    expect((await remove(plan)).status).toBe(409);
    expect(await git('rev-parse', 'topic')).toBe(plan.commit);
    await git('branch', 'main');
    const next = await preflight();
    await git('switch', 'topic');
    const response = await post('/api/workspaces', {
      name: 'Late workspace',
      worktreePaths: [repoPath],
    });
    expect(response.status).toBe(200);
    await git('switch', '--detach');
    expect((await remove(next.plan)).status).toBe(409);
    expect(await git('rev-parse', 'topic')).toBe(plan.commit);
  });

  it('rejects malformed requests and remote refs as deletion targets', async () => {
    /// @case A caller sends invalid JSON shapes, Git options, or a remote ref as a branch name.
    /// @expect No invalid request obtains a deletion token or mutates repository refs.
    const before = await git('show-ref');
    for (const input of [
      null,
      {},
      { repoPath, branch: '--all' },
      { repoPath, branch: 'refs/remotes/origin/main' },
    ]) {
      const response = await post(`${branchDeletionPath}/preflight`, input);
      if (response.status === 200) {
        expect(await response.text()).not.toContain('"token":');
      } else {
        expect(response.status).toBe(400);
      }
    }
    expect(await git('show-ref')).toBe(before);
  });
});
