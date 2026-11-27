import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  branchDeletionPath,
  BranchDeletionCheck,
  PreflightState,
  type BranchDeletionEvent,
  type BranchDeletionPlan,
} from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGlinkRequestHandler } from '../src/workspace/workspace-request-handler.ts';

const execute = promisify(execFile);
const prefix = join(tmpdir(), 'glink-branch-deletion-');

describe('Protected local branch deletion through HTTP in temporary repositories', () => {
  let directory: string;
  let repoPath: string;
  let origin: string;
  let server: Server;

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
    server = createServer(await createGlinkRequestHandler({ glinkHome: join(directory, 'home') }));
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
    expect(events.filter((event) => 'progress' in event)).toHaveLength(10);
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

  it('blocks commits retained only by detached HEAD and reflog', async () => {
    /// @case topic owns a unique commit, and HEAD is detached at that same commit.
    /// @expect Detached HEAD is not a persistent reference, even when git -d would allow deletion.
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Unique');
    await git('switch', '--detach');
    const { plan } = await preflight();
    expect(plan.token).toBeUndefined();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.commits)?.state)
      .toBe(PreflightState.error);
  });

  it('honors Git upstream merge rules even when another branch retains the commits', async () => {
    /// @case topic is merged into main but its configured upstream still predates its tip.
    /// @expect Deletion is blocked rather than falling back to -D or ignoring the upstream.
    await git('branch', 'upstream');
    await git('switch', 'topic');
    await git('commit', '--allow-empty', '-m', 'Topic');
    await git('branch', '--set-upstream-to=upstream', 'topic');
    await git('switch', 'main');
    await git('merge', '--ff-only', 'topic');
    const { plan } = await preflight();
    expect(plan.retainingRefs).toContain('refs/heads/main');
    expect(plan.token).toBeUndefined();
    expect(plan.checks.find((check) => check.id === BranchDeletionCheck.merged)?.state)
      .toBe(PreflightState.error);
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

  it('requires new confirmation if the comparison HEAD moves', async () => {
    /// @case topic stays unchanged, but main receives a commit after preflight.
    /// @expect The changed merge-check snapshot invalidates confirmation without deleting topic.
    const { plan } = await preflight();
    await git('commit', '--allow-empty', '-m', 'Later');
    expect((await remove(plan)).status).toBe(409);
    expect(await git('rev-parse', 'topic')).toBe(plan.commit);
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
