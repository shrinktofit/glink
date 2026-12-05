import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContributionPointService } from '@glink/contribution-point-service';
import { CommitMergeReason, CommitMergeStatus } from '@glink/protocol/git';
import { gitHostingContributionPoint } from '@glink/protocol/git-hosting';
import type { ExtensionContributionSource } from '@glink/protocol/extension-main';
import { GitHostingService } from '../src/git/git-hosting-service.ts';
import { CommitMergeService } from '../src/git/commit-merge-service.ts';
import { runGit } from '../src/git/run-git.ts';
import { createTestWorkspaceRequestHandler } from './fixtures/http-api.ts';
import type {
  BranchDeletionEvent,
  WorktreeDeletionPlan,
  WorkspaceWorktreeDeletionInspection,
} from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';

describe('Squash merge evidence checked against real Git history and retained references', () => {
  let directory: string;
  let hosting: GitHostingService;
  let merges: CommitMergeService;
  let head: string;
  let squash: string;
  let commits: string[];
  let complete: boolean;
  let list: ReturnType<typeof vi.fn>;
  let details: ReturnType<typeof vi.fn>;
  const signal = new AbortController().signal;
  const options = { excludedRefs: ['refs/heads/topic'], branch: 'topic' };

  async function withServer(action: (origin: string) => Promise<void>) {
    const server = createServer(await createTestWorkspaceRequestHandler({
      glinkHome: join(directory, 'home'),
      gitHosting: hosting,
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected HTTP test server.');
    }
    try {
      await action(`http://127.0.0.1:${address.port}/api`);
    } finally {
      await new Promise<void>((fulfill, reject) => server.close((error) =>
        error ? reject(error) : fulfill()));
    }
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'glink-merge-proof-'));
    const git = (args: string[]) => runGit(directory, args);
    await git(['init', '-b', 'main']);
    await git(['config', 'user.name', 'Glink Test']);
    await git(['config', 'user.email', 'test@glink.local']);
    await git(['config', 'commit.gpgsign', 'false']);
    await git([
      'commit',
      '--allow-empty',
      '-m',
      'Base',
    ]);
    await git(['switch', '-c', 'topic']);
    commits = [];
    for (const value of ['one', 'two']) {
      await writeFile(join(directory, 'file.txt'), value);
      await git(['add', 'file.txt']);
      await git(['commit', '-m', value]);
      commits.push((await git(['rev-parse', 'HEAD'])).trim());
    }
    head = commits[1];
    await git(['switch', 'main']);
    await git(['merge', '--squash', 'topic']);
    await git(['commit', '-m', 'Squash topic (#7)']);
    squash = (await git(['rev-parse', 'HEAD'])).trim();
    await git([
      'remote',
      'add',
      'origin',
      'https://forge.invalid/owner/repo.git',
    ]);
    complete = true;
    const record = () => ({
      id: '7',
      head,
      mergeCommit: squash,
      sourceBranch: 'topic',
      baseBranch: 'main',
    });
    list = vi.fn(() => Promise.resolve([record()]));
    details = vi.fn(() => Promise.resolve({ ...record(), commits: [...commits], complete }));
    const contributions = new ContributionPointService<ExtensionContributionSource>(vi.fn());
    hosting = new GitHostingService(contributions);
    contributions.registerContribution(gitHostingContributionPoint, {
      sourceId: 'fixture',
      source: { extensionId: 'fixture', contributionId: 'fixture', signal },
      value: { matchOrigin: () => Promise.resolve({
        getPullRequestUrl: (id: string) => `https://forge.invalid/owner/repo/pulls/${id}`,
        listMergedPullRequests: list,
        getMergedPullRequest: details,
      }) },
    });
    merges = new CommitMergeService(hosting);
  });

  afterEach(async () => {
    hosting.close();
    if (!directory.startsWith(join(tmpdir(), 'glink-merge-proof-'))) {
      throw new Error('Unexpected merge proof fixture.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  it('uses the live baseline reference and keeps a Git-confirmed merge healthy on API failure',
    async () => {
      /// @case A baseline ref moves to HEAD while the optional PR lookup fails.
      /// @expect Re-read the live ref and publish the healthy local result before platform lookup.
      await runGit(directory, ['update-ref', 'refs/heads/baseline', head]);
      list.mockRejectedValue(new Error('Platform unavailable'));
      const progress: unknown[] = [];
      const checked = await merges.inspect(directory, head, {
        branch: 'topic',
        baseline: { ref: 'refs/heads/baseline' },
      }, signal, (local) => progress.push(structuredClone(local.result)));
      expect(checked.result.baseline).toEqual({
        ref: 'refs/heads/baseline',
        commit: head,
        merged: true,
      });
      expect(progress[0]).toMatchObject({ baseline: { merged: true } });
      await runGit(directory, ['update-ref', 'refs/heads/baseline', `${squash}~1`]);
      const moved = await merges.inspect(directory, head, {
        baseline: { ref: 'refs/heads/baseline' },
      }, signal);
      expect(moved.result.baseline?.merged).toBe(false);
      expect(moved.result.containingRefs).toContain('refs/heads/topic');
    },
  );

  it('recognizes squash into the baseline even when the source branch still retains HEAD',
    async () => {
      /// @case The source branch remains locally after its PR was squash merged into main.
      /// @expect Do not stop at local retention; confirm baseline integration using the PR.
      const checked = await merges.inspect(directory, head, {
        branch: 'topic',
        baseline: { ref: 'refs/heads/main' },
      }, signal);
      expect(checked.result.status).toBe(CommitMergeStatus.confirmed);
      expect(checked.result.baseline).toMatchObject({
        ref: 'refs/heads/main',
        commit: squash,
        merged: true,
      });
      expect(checked.result.pullRequests.map((pull) => pull.id)).toEqual(['7']);
      expect(details).toHaveBeenCalledOnce();
    },
  );

  it('distinguishes retained commits from integration into another baseline', async () => {
    /// @case The PR merged into main, while the project baseline release is still at the base.
    /// @expect Preserve retention proof without claiming the PR has been integrated into release.
    await runGit(directory, ['branch', 'release', `${squash}~1`]);
    const checked = await merges.inspect(directory, head, {
      branch: 'topic',
      baseline: { ref: 'refs/heads/release' },
    }, signal);
    expect(checked.result.status).toBe(CommitMergeStatus.confirmed);
    expect(checked.result.baseline?.merged).toBe(false);
    expect(checked.result.containingRefs).toContain('refs/heads/topic');
  });

  it('reports absent baseline refs without using a stored commit as a substitute', async () => {
    /// @case A project has no baseline ref, or its previously configured ref has been deleted.
    /// @expect Retention stays known, while baseline integration remains explicitly unconfirmed.
    for (const ref of [undefined, 'refs/heads/missing']) {
      const checked = await merges.inspect(directory, head, { baseline: { ref } }, signal);
      expect(checked.result.status).toBe(CommitMergeStatus.confirmed);
      expect(checked.result.baseline).toEqual({ ref, merged: false });
      expect(checked.result.containingRefs).toContain('refs/heads/topic');
    }
  });

  it('streams live baseline confirmation before optional PR lookup without updating the snapshot',
    async () => {
      /// @case The pinned baseline commit stays old while its ref advances to the checkout HEAD.
      /// @expect Stream healthy status before PR lookup completes; leave the saved snapshot intact.
      const base = (await runGit(directory, ['rev-parse', `${squash}~1`])).trim();
      const linked = join(directory, 'linked');
      await runGit(directory, [
        'worktree',
        'add',
        '--detach',
        linked,
        head,
      ]);
      await runGit(directory, ['branch', 'baseline', base]);
      const pending = Promise.withResolvers<never[]>();
      list.mockReturnValue(pending.promise);
      await withServer(async (origin) => {
        const request = async (path: string, method: string, body?: unknown) => {
          const response = await fetch(`${origin}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          expect(response.status).toBe(200);
          return response;
        };
        const workspace = await (await request('/workspaces', 'POST', {
          name: 'Live baseline',
          worktreePaths: [linked],
        })).json() as WorkspaceDocument;
        const project = workspace.projects[0];
        await request(`/workspaces/${workspace.id}/projects/${project.id}`, 'PATCH', {
          name: project.name,
          settled: project.settled,
          binding: project.binding,
          dependencyIds: [],
          baseline: { commit: base, ref: 'refs/heads/baseline' },
        });
        const inspection = await (await request(
          `/workspaces/${workspace.id}/worktree-deletion`, 'GET',
        )).json() as WorkspaceWorktreeDeletionInspection;
        await runGit(directory, ['update-ref', 'refs/heads/baseline', head]);
        const response = await fetch(`${origin}/worktree-deletion/merge-check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
          body: JSON.stringify({ token: inspection.token, path: linked }),
        });
        const reader = response.body!.getReader();
        try {
          const first = await reader.read();
          const event = JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0]);
          expect(event.result.baseline).toEqual({
            ref: 'refs/heads/baseline',
            commit: head,
            merged: true,
          });
        } finally {
          pending.resolve([]);
          while (!(await reader.read()).done) { /* Consume the completed stream. */ }
        }
        const saved = await (await request(`/workspaces/${workspace.id}`, 'GET'))
          .json() as WorkspaceDocument;
        expect(saved.projects[0].baseline?.commit).toBe(base);
      });
    },
  );

  it.each([false, true])('binds branch confirmation to retained squash evidence: remove %s',
    async (removeReference) => {
      /// @case A branch deletion is reviewed using a merged PR; its squash reference may disappear.
      /// @expect Delete only while the squash remains retained, with no second platform lookup.
      await withServer(async (origin) => {
        const post = (path: string, input: unknown) => fetch(`${origin}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        const preflight = await post('/branch-deletion/preflight', {
          repoPath: directory,
          branch: 'topic',
        });
        const events = (await preflight.text()).trim().split('\n')
          .map((line) => JSON.parse(line) as BranchDeletionEvent);
        const completed = events.find((event) => 'plan' in event)!;
        if (!('plan' in completed)) {
          throw new Error('Expected branch plan.');
        }
        const checked = await post('/branch-deletion/merge-check', { token: completed.plan.token });
        expect(await checked.json()).toMatchObject({ status: CommitMergeStatus.confirmed });
        if (removeReference) {
          await runGit(directory, ['update-ref', 'refs/heads/main', 'HEAD~1']);
        }
        const deleted = await post('/branch-deletion/execute', { token: completed.plan.token });
        expect(deleted.status).toBe(removeReference ? 409 : 200);
        expect((await runGit(directory, ['branch', '--list', 'topic'])).trim().length > 0)
          .toBe(removeReference);
        expect(details).toHaveBeenCalledOnce();
      });
    },
  );

  it.each(['single', 'workspace'])('revalidates merge evidence before %s worktree deletion',
    async (mode) => {
      /// @case A detached checkout is confirmed through a merged PR, then the squash loses its ref.
      /// @expect Both single and workspace plans reject execution before removing any files.
      const linked = join(directory, 'linked');
      await runGit(directory, [
        'worktree',
        'add',
        '--detach',
        linked,
        head,
      ]);
      await runGit(directory, ['branch', '-D', 'topic']);
      await withServer(async (origin) => {
        const post = (path: string, input: unknown) => fetch(`${origin}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        let token: string;
        let workspaceId: string | undefined;
        if (mode === 'workspace') {
          const workspace = await (await post('/workspaces', {
            name: 'Merged work',
            worktreePaths: [linked],
          })).json() as WorkspaceDocument;
          workspaceId = workspace.id;
          const inspection = await (await fetch(
            `${origin}/workspaces/${workspace.id}/worktree-deletion`,
          )).json() as WorkspaceWorktreeDeletionInspection;
          token = inspection.token;
        } else {
          const plan = await (await post('/worktree-deletion/plan', {
            worktreePath: linked,
          })).json() as WorktreeDeletionPlan;
          token = plan.token;
        }
        const checked = await post('/worktree-deletion/merge-check', { token, path: linked });
        expect(await checked.json()).toMatchObject({ status: CommitMergeStatus.confirmed });
        if (workspaceId) {
          const plan = await (await post(`/workspaces/${workspaceId}/worktree-deletion/plan`, {
            token,
            worktreePaths: [linked],
          })).json() as WorktreeDeletionPlan;
          token = plan.token;
        }
        await runGit(directory, ['update-ref', 'refs/heads/main', 'HEAD~1']);
        const deleted = await post('/worktree-deletion/execute', { token });
        expect(deleted.status).toBe(409);
        expect(existsSync(linked)).toBe(true);
        expect(details).toHaveBeenCalledOnce();
      });
    },
  );

  it('recognizes squash coverage, caches merged records and keeps later commits unconfirmed',
    async () => {
      /// @case Two original commits are squash merged, then the source receives another commit.
      /// @expect Confirm the first two, reuse their PR record and flag the newly appended commit.
      const first = await merges.inspect(directory, head, options, signal);
      expect(first.result).toMatchObject({
        status: CommitMergeStatus.confirmed,
        total: 2,
        uncovered: 0,
      });
      expect(first.result.pullRequests[0].retainingRefs).toContain('refs/heads/main');
      await runGit(directory, ['switch', 'topic']);
      await runGit(directory, [
        'commit',
        '--allow-empty',
        '-m',
        'Not merged',
      ]);
      const current = (await runGit(directory, ['rev-parse', 'HEAD'])).trim();
      const second = await merges.inspect(directory, current, {
        excludedRefs: options.excludedRefs,
      }, signal);
      expect(second.result).toMatchObject({ status: CommitMergeStatus.partial, uncovered: 1 });
      expect(list).toHaveBeenCalledOnce();
      expect(details).toHaveBeenCalledOnce();
    },
  );

  it('rejects truncated lists and squash commits without retaining refs', async () => {
    /// @case The provider returns a truncated list, then the main ref disappears.
    /// @expect Neither condition can grant positive deletion evidence.
    complete = false;
    expect((await merges.inspect(directory, head, options, signal)).result.reason)
      .toBe(CommitMergeReason.incomplete);
    complete = true;
    await runGit(directory, ['switch', 'topic']);
    await runGit(directory, ['update-ref', '-d', 'refs/heads/main']);
    const checked = await merges.inspect(directory, head, { ...options, refresh: true }, signal);
    expect(checked.result.reason).toBe(CommitMergeReason.notRetained);
  });

  it('revalidates cached evidence locally and rejects changed origins', async () => {
    /// @case Deletion was reviewed using a PR proof, then the repository origin changes.
    /// @expect Revalidation rejects the proof without performing another platform request.
    const checked = await merges.inspect(directory, head, options, signal);
    await merges.validate(directory, checked.evidence!, options.excludedRefs);
    await runGit(directory, [
      'remote',
      'set-url',
      'origin',
      'https://other.invalid/repo.git',
    ]);
    await expect(merges.validate(directory, checked.evidence!, options.excludedRefs))
      .rejects.toThrow('origin');
    expect(details).toHaveBeenCalledOnce();
  });

  it('retains the local-reference evidence discovered by an asynchronous check', async () => {
    /// @case A backup ref appears after preflight, confirms retention, then disappears.
    /// @expect Revalidation must reject deletion despite not having used a remote PR.
    await runGit(directory, ['branch', 'backup', head]);
    const checked = await merges.inspect(directory, head, options, signal);
    expect(checked.result.status).toBe(CommitMergeStatus.confirmed);
    expect(checked.evidence).toBeDefined();
    await runGit(directory, ['branch', '-D', 'backup']);
    await expect(merges.validate(directory, checked.evidence!, options.excludedRefs))
      .rejects.toThrow('保留引用');
    expect(list).not.toHaveBeenCalled();
  });

  it('checks a supplied PR link without trusting a link from another repository', async () => {
    /// @case An old PR is supplied directly, or a link points at an unrelated project.
    /// @expect Validate the repository URL and do not enumerate recent PRs for a direct lookup.
    const checked = await merges.inspect(directory, head, {
      ...options,
      pullRequest: 'https://forge.invalid/owner/repo/pulls/7',
    }, signal);
    expect(checked.result.status).toBe(CommitMergeStatus.confirmed);
    expect(list).not.toHaveBeenCalled();
    const rejected = await merges.inspect(directory, head, {
      ...options,
      pullRequest: 'https://evil.invalid/owner/repo/pulls/7',
    }, signal);
    expect(rejected.result.status).toBe(CommitMergeStatus.unconfirmed);
  });
});
