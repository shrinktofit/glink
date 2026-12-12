import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { toolsPath } from '@glink/protocol/tools';
import {
  PreflightState,
  type WorkspaceWorktreeDeletionPlan,
  type WorktreeDeletionReviewPlan,
  type WorktreeDeletionPlan,
  type WorktreeDeletionResult,
} from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import { beforeEach, afterEach, describe, it, expect } from 'vitest';

import {
  createTestGitHostingService,
  createTestWorkspaceRequestHandler,
} from './fixtures/http-api.ts';

const execute = promisify(execFile);
const prefix = join(tmpdir(), 'glink-mcp-');

describe('Glink workspace tool API against temporary Git repositories', () => {
  let directory: string;
  let home: string;
  let origin: string;
  let server: Server;
  let hosting: ReturnType<typeof createTestGitHostingService>;

  async function git(path: string, ...args: string[]) {
    const { stdout } = await execute(
      'git',
      [
        '-C',
        path,
        '-c',
        'user.name=Glink Test',
        '-c',
        'user.email=test@glink.local',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
      },
    );

    return stdout.trim();
  }

  async function repository(name: string) {
    const path = join(directory, name);
    await mkdir(path);
    await git(path, 'init', '-b', 'main');
    await writeFile(join(path, 'file.txt'), 'base');
    await git(path, 'add', '.');
    await git(path, 'commit', '-m', 'Base');

    return path;
  }

  function requestTool(name: string, args: Record<string, unknown> = {}) {
    return fetch(`${origin}${toolsPath}/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
  }

  async function call<T = WorkspaceDocument>(
    name: string,
    args: Record<string, unknown> = {},
  ) {
    const response = await requestTool(name, args);
    const result = await response.json() as T;

    expect(response.status, JSON.stringify(result)).toBe(200);
    return result;
  }

  async function start() {
    hosting = createTestGitHostingService();
    const requestHandler = await createTestWorkspaceRequestHandler({
      glinkHome: home,
      gitHosting: hosting,
    });
    server = createServer(requestHandler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address');
    }

    origin = `http://127.0.0.1:${address.port}`;
  }

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    home = join(directory, 'home');
    await start();
  });

  afterEach(async () => {
    await new Promise<void>((fulfill, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          fulfill();
        }
      });
    });

    hosting.close();
    if (!directory.startsWith(prefix)) {
      throw new Error('Unexpected fixture path');
    }

    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  it('rejects unsupported methods, unknown tools and malformed JSON', async () => {
    /// @case Calls target an unsupported method, a missing tool or an invalid JSON body.
    /// @expect Return 405, 404 and 400 respectively without changing workspace state.
    const method = await fetch(`${origin}${toolsPath}/list_workspaces`);
    expect(method.status).toBe(405);
    expect(method.headers.get('Allow')).toBe('POST');

    const missing = await requestTool('missing_tool');
    expect(missing.status).toBe(404);

    const malformed = await fetch(`${origin}${toolsPath}/list_workspaces`, {
      method: 'POST',
      body: '{',
    });
    expect(malformed.status).toBe(400);

    const catalog = await call('list_workspaces');
    expect(catalog).toEqual({ workspaces: [] });
  });

  it('reads metadata without writes and synchronizes only on request', async () => {
    /// @case A registered worktree gains a Git submodule after the workspace was saved.
    /// @expect Reads leave YAML untouched; explicit sync persists automatic submodule membership.
    const parent = await repository('parent');
    const child = await repository('child');
    const workspace = await call('create_workspace', {
      name: 'MCP',
      worktreePaths: [parent],
    });

    await git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', child, 'child');

    const path = join(home, 'workspaces', `${workspace.id}.glink-workspace.yaml`);
    const before = await readFile(path, 'utf8');
    const savedWorkspace = await call('get_workspace', { workspaceId: workspace.id });

    expect(savedWorkspace.projects).toHaveLength(1);

    await call('list_workspaces');
    expect(await readFile(path, 'utf8')).toBe(before);

    const synchronizedWorkspace = await call(
      'sync_workspace',
      { workspaceId: workspace.id },
    );
    expect(synchronizedWorkspace.projects).toHaveLength(2);
  }, 20000);

  it('finds every saved membership of one exact worktree without synchronizing', async () => {
    /// @case Two workspaces share a root. Query it through an alias, a subdirectory and a
    /// distinct linked checkout after a new submodule appears on disk.
    /// @expect Report the two matching project identities only for that root. Leave the saved
    /// documents untouched, reject relative paths and match missing checkouts by saved path.
    const root = await repository('root');
    const linked = join(directory, 'linked');
    await git(root, 'worktree', 'add', '--detach', linked);
    const alias = join(directory, 'alias');
    await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const first = await call('create_workspace', { name: 'First', worktreePaths: [root] });
    const second = await call('create_workspace', { name: 'Second', worktreePaths: [alias] });
    const child = await repository('source');
    await git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', child, 'child');
    const tool = 'find_workspaces_by_worktree';
    const expected = [first, second].map((workspace) => ({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      projectId: workspace.projects[0].id,
      projectName: workspace.projects[0].name,
      worktreePath: workspace.projects[0].worktreePath,
    }));
    for (const worktreePath of [root, `${alias.replaceAll('\\', '/')}/`]) {
      const result = await call<{ matches: unknown[] }>(tool, { worktreePath });
      expect(result.matches).toHaveLength(2);
      expect(result.matches).toEqual(expect.arrayContaining(expected));
    }
    for (const worktreePath of [linked, join(root, 'child'), join(root, 'missing')]) {
      expect(await call(tool, { worktreePath })).toEqual({ matches: [] });
    }
    for (const input of [{}, { worktreePath: 'relative' }, { worktreePath: root, sync: true }]) {
      expect((await requestTool(tool, input)).status).toBe(400);
    }
    for (const workspace of [first, second]) {
      expect(await call('get_workspace', { workspaceId: workspace.id })).toEqual(workspace);
    }
    const sha = await git(child, 'rev-parse', 'HEAD');
    await git(child, 'update-index', '--add', '--cacheinfo', `160000,${sha},pending`);
    const third = await call('create_workspace', { name: 'Third', worktreePaths: [child] });
    const pending = await call(tool, { worktreePath: join(child, 'pending') });
    expect(pending).toMatchObject({
      matches: [{ workspaceId: third.id, projectId: third.projects[1].id }],
    });
  }, 30000);

  it('shares HTTP workspace state and applies concurrent patches atomically', async () => {
    /// @case Two clients update different project fields and later remove workspace memberships.
    /// @expect Preserve untouched fields and Git data; HTTP sees the same persisted document.
    const first = await repository('first');
    const second = await repository('second');

    let workspace = await call('create_workspace', {
      name: 'MCP',
      worktreePaths: [first],
    });

    workspace = await call('add_project', {
      workspaceId: workspace.id,
      worktreePath: second,
      parentId: workspace.projects[0].id,
    });

    const id = workspace.projects[0].id;

    await Promise.all([
      call('update_project', {
        workspaceId: workspace.id,
        projectId: id,
        changes: { settled: true },
      }),
      call('update_project', {
        workspaceId: workspace.id,
        projectId: id,
        changes: { name: 'Renamed' },
      }),
    ]);

    workspace = await call('get_workspace', { workspaceId: workspace.id });

    expect(workspace.projects[0]).toMatchObject({
      name: 'Renamed',
      settled: true,
    });
    expect(workspace.connections).toHaveLength(1);

    await git(first, 'branch', 'alternate');
    workspace = await call('update_project', {
      workspaceId: workspace.id,
      projectId: id,
      changes: {
        binding: {
          kind: 'branch',
          revision: 'refs/heads/alternate',
        },
      },
    });

    expect(workspace.projects[0].binding.revision).toBe('refs/heads/alternate');
    expect(await git(first, 'branch', '--show-current')).toBe('main');

    const sha = await git(first, 'rev-parse', 'HEAD');
    workspace = await call('update_project', {
      workspaceId: workspace.id,
      projectId: id,
      changes: {
        baseline: { commit: sha, ref: 'refs/heads/main' },
        binding: {
          kind: 'commit',
          revision: sha.slice(0, 8),
        },
      },
    });

    expect(workspace.projects[0]).toMatchObject({
      name: 'Renamed',
      settled: true,
      baseline: { commit: sha, ref: 'refs/heads/main' },
      binding: {
        kind: 'commit',
        revision: sha,
      },
    });
    expect(await git(first, 'branch', '--show-current')).toBe('main');

    const response = await fetch(`${origin}/api/workspaces/${workspace.id}`);
    expect(await response.json()).toEqual(workspace);

    const before = await git(first, 'rev-parse', 'HEAD');
    workspace = await call('remove_project', {
      workspaceId: workspace.id,
      projectId: workspace.projects[1].id,
    });

    expect(workspace.projects).toHaveLength(1);

    await call('remove_workspace', { workspaceId: workspace.id });

    expect(await git(first, 'rev-parse', 'HEAD')).toBe(before);
    expect(await readFile(join(second, 'file.txt'), 'utf8')).toBe('base');
  }, 20000);

  it('patches enablement through MCP with the same confirmation rules as the UI', async () => {
    /// @case An MCP caller disables a dirty project, confirms, then edits unrelated metadata.
    /// @expect Confirmation is required, enabled stays false and no Git mutation occurs.
    const path = await repository('project');
    const workspace = await call('create_workspace', {
      name: 'MCP',
      worktreePaths: [path],
    });
    const project = workspace.projects[0];
    expect(project.enabled).toBe(true);
    await writeFile(join(path, 'file.txt'), 'local edits');
    const input = { workspaceId: workspace.id, projectId: project.id };
    const refused = await requestTool('update_project', {
      ...input,
      changes: { enabled: false },
    });
    expect(refused.status).toBe(409);
    const confirmation = await refused.json();
    expect(confirmation.disableConfirmation.reasons.join('\n')).toContain('未提交');
    await call('update_project', {
      ...input,
      changes: { enabled: false, confirmDisable: true },
    });
    const edited = await call('update_project', {
      ...input,
      changes: { name: 'Edited metadata' },
    });
    expect(edited.projects[0]).toMatchObject({ enabled: false, name: 'Edited metadata' });
    const invalid = await requestTool('update_project', {
      ...input,
      changes: { enabled: true, confirmDisable: true },
    });
    expect(invalid.status).toBe(400);
    expect(await git(path, 'diff', '--cached', '--name-only')).toBe('');
    expect(await readFile(join(path, 'file.txt'), 'utf8')).toBe('local edits');
  }, 20000);

  it('deletes an unregistered linked worktree by path and keeps its branch', async () => {
    /// @case A linked checkout has never been added to any Glink workspace.
    /// @expect Preflight is read-only, needs no workspace IDs, reports retained refs and
    /// execution deletes only that checkout with a single-use token, preserving its branch.
    const main = await repository('main');
    const linked = join(directory, 'linked');
    await git(main, 'worktree', 'add', '-b', 'topic', linked);
    const plan = await call<WorktreeDeletionReviewPlan>(
      'plan_worktree_deletion', { worktreePath: linked },
    );
    expect(plan.token).toBeTruthy();
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0].references).toEqual([]);
    expect(plan.candidates[0].checks).toMatchObject({
      references: { state: PreflightState.ok },
      changes: { state: PreflightState.ok },
      merge: { state: PreflightState.note },
    });
    expect(plan.candidates[0].checks.merge.detail).toContain('refs/heads/topic');
    expect(await call('list_workspaces')).toEqual({ workspaces: [] });
    expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
    const result = await call<WorktreeDeletionResult>('execute_worktree_deletion', {
      token: plan.token,
    });
    expect(result.deleted.map((path) => path.replaceAll('\\', '/')))
      .toEqual([linked.replaceAll('\\', '/')]);
    expect(result.remaining).toEqual([]);
    expect(result.recordErrors).toEqual([]);
    expect(await git(main, 'rev-parse', 'refs/heads/topic'))
      .toBe(await git(main, 'rev-parse', 'HEAD'));
    await expect(readdir(linked)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await requestTool('execute_worktree_deletion', { token: plan.token })).status)
      .toBe(409);
  }, 30000);

  it.each(['HEAD', 'dirty files', 'workspace references'])(
    'revalidates %s for an unregistered path deletion', async (change) => {
      /// @case After path preflight an unmanaged worktree gains a commit, edits or a Glink
      /// reference.
      /// @expect Consume the stale token and reject deletion while preserving all checkout files.
      const main = await repository('main');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '-b', 'topic', linked);
      const plan = await call<WorktreeDeletionReviewPlan>(
        'plan_worktree_deletion', { worktreePath: linked },
      );
      if (change === 'HEAD') {
        await git(linked, 'commit', '--allow-empty', '-m', 'New commit');
      } else if (change === 'dirty files') {
        await writeFile(join(linked, 'untracked.txt'), 'new edits');
      } else {
        await call('create_workspace', { name: 'New reference', worktreePaths: [linked] });
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await requestTool('execute_worktree_deletion', { token: plan.token })).status)
          .toBe(409);
      }
      expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
      if (change === 'dirty files') {
        expect(await readFile(join(linked, 'untracked.txt'), 'utf8')).toBe('new edits');
      }
    }, 30000,
  );

  it('reviews all Glink references and cleans their records when deleting by path', async () => {
    /// @case Two Glink workspaces reference the checkout selected by absolute path.
    /// @expect Warn about both references; remove their projects only after execution,
    /// preserving both workspaces and the repository branch.
    const main = await repository('main');
    const linked = join(directory, 'linked');
    await git(main, 'worktree', 'add', '-b', 'topic', linked);
    const workspaces = await Promise.all(['First', 'Second'].map((name) =>
      call('create_workspace', { name, worktreePaths: [linked] })));
    const plan = await call<WorktreeDeletionReviewPlan>(
      'plan_worktree_deletion', { worktreePath: linked },
    );
    expect(plan.candidates[0].references).toHaveLength(2);
    expect(plan.candidates[0].checks.references.state).toBe(PreflightState.warn);
    for (const workspace of workspaces) {
      expect(plan.candidates[0].checks.references.detail).toContain(workspace.name);
      expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toHaveLength(1);
    }
    const result = await call<WorktreeDeletionResult>('execute_worktree_deletion', {
      token: plan.token,
    });
    expect(result.failed).toBeUndefined();
    expect(result.recordErrors).toEqual([]);
    for (const workspace of workspaces) {
      expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toEqual([]);
    }
  }, 30000);

  it('rejects invalid path roots and protected worktree topology', async () => {
    /// @case Select a relative path, ordinary directory, junction, non-root path, main checkout
    /// with a linked consumer, or a locked worktree.
    /// @expect Refuse every plan without deleting files or changing worktree registrations.
    const main = await repository('main');
    const linked = join(directory, 'linked');
    await git(main, 'worktree', 'add', '-b', 'topic', linked);
    const ordinary = join(directory, 'ordinary');
    await mkdir(ordinary);
    const alias = join(directory, 'alias');
    await symlink(linked, alias, process.platform === 'win32' ? 'junction' : 'dir');
    for (const worktreePath of [
      'linked',
      ordinary,
      alias,
      join(linked, 'folder'),
      main,
    ]) {
      expect((await requestTool('plan_worktree_deletion', { worktreePath })).status).toBe(409);
    }
    await git(main, 'worktree', 'lock', linked);
    expect((await requestTool('plan_worktree_deletion', { worktreePath: linked })).status)
      .toBe(409);
    await git(main, 'worktree', 'unlock', linked);
    expect(await readFile(join(main, 'file.txt'), 'utf8')).toBe('base');
    expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
    expect(await git(main, 'worktree', 'list', '--porcelain'))
      .toContain(linked.replaceAll('\\', '/'));
  }, 30000);

  it('binds path execution tokens and blocks dependencies from outside the deletion scope',
    async () => {
      /// @case Use UI/workspace tokens for path execution or a path token for workspace execution;
      /// then plan a referenced path with a surviving project depending on it.
      /// @expect None of these requests can delete files or remove Glink project records.
      const main = await repository('main');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '-b', 'topic', linked);
      const plan = await call<WorktreeDeletionReviewPlan>('plan_worktree_deletion', {
        worktreePath: linked,
      });
      const response = await fetch(`${origin}/api/worktree-deletion/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ worktreePath: linked }),
      });
      expect(response.status).toBe(200);
      const uiPlan = await response.json() as WorktreeDeletionPlan;
      const other = await repository('other');
      const workspace = await call('create_workspace', {
        name: 'Dependent',
        worktreePaths: [linked, other],
        dependencies: [{ fromPath: other, toPath: linked }],
      });
      const workspacePlan = await call<WorkspaceWorktreeDeletionPlan>(
        'plan_workspace_worktree_deletion', {
          workspaceId: workspace.id,
          projectIds: [workspace.projects.find((project) => project.name === 'linked')!.id],
        },
      );
      expect(workspacePlan.token).toBeTruthy();
      for (const token of [uiPlan.token, workspacePlan.token]) {
        expect((await requestTool('execute_worktree_deletion', { token })).status).toBe(409);
      }
      expect((await requestTool('execute_workspace_worktree_deletion', { token: plan.token }))
        .status).toBe(409);
      const blocked = await requestTool('plan_worktree_deletion', { worktreePath: linked });
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({ error: expect.stringContaining('仍依赖') });
      expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
      expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toHaveLength(2);
    },
    30000,
  );

  it('warns about unretained detached commits without inventing a baseline', async () => {
    /// @case An unmanaged detached checkout has a unique commit with no surviving branch/tag.
    /// @expect Keep the commit warning explicit and do not infer main/master as its baseline.
    const main = await repository('main');
    const linked = join(directory, 'linked');
    await git(main, 'worktree', 'add', '--detach', linked);
    await git(linked, 'commit', '--allow-empty', '-m', 'Unretained');
    const plan = await call<WorktreeDeletionReviewPlan>('plan_worktree_deletion', {
      worktreePath: linked,
    });
    expect(plan.token).toBeTruthy();
    expect(plan.candidates[0].checks.merge.state).toBe(PreflightState.warn);
    expect(plan.candidates[0].merge?.baseline).toBeUndefined();
    expect(plan.candidates[0].worktrees[0].survivingRefs).toEqual([]);
    expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
  }, 30000);

  it('reviews recursive unmanaged submodules and independent repository data loss', async () => {
    /// @case An unmanaged main repository contains an initialized submodule with local edits.
    /// @expect Include both targets and their risks; delete only this reviewed closure while
    /// preserving the separate submodule source repository and without registering a workspace.
    const source = await repository('source');
    const parent = await repository('parent');
    await git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child');
    await git(parent, 'commit', '-am', 'Add child');
    await writeFile(join(parent, 'child', 'file.txt'), 'child edits');
    const plan = await call<WorktreeDeletionReviewPlan>('plan_worktree_deletion', {
      worktreePath: parent,
    });
    expect(plan.token).toBeTruthy();
    expect(plan.candidates).toHaveLength(2);
    const root = plan.candidates.find((candidate) =>
      candidate.path.replaceAll('\\', '/') === parent.replaceAll('\\', '/'))!;
    const child = plan.candidates.find((candidate) => candidate !== root)!;
    expect(root.checks.repository?.state).toBe(PreflightState.warn);
    expect(root.checks.merge.state).toBe(PreflightState.warn);
    expect(child.checks.changes.state).toBe(PreflightState.warn);
    expect(child.checks.repository).toBeUndefined();
    expect(await call('list_workspaces')).toEqual({ workspaces: [] });
    const result = await call<WorktreeDeletionResult>('execute_worktree_deletion', {
      token: plan.token,
    });
    expect(result.deleted).toHaveLength(2);
    expect(result.remaining).toEqual([]);
    expect(result.failed).toBeUndefined();
    await expect(readdir(parent)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('base');
  }, 30000);

  it.skipIf(process.platform !== 'win32')('recovers an unmanaged partial deletion after restart',
    async () => {
      /// @case A process holds an unmanaged checkout's directory during deletion; Glink restarts
      /// after Git removes its contents and registration but leaves the occupied directory.
      /// @expect Reject new residue contents, then use a fresh path plan to finish cleanup after
      /// release, without adopting the worktree or deleting its branch.
      const main = await repository('main');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '-b', 'topic', linked);
      const holder = spawn(process.execPath, ['-e',
        'process.stdin.resume(); process.stdout.write(\'ready\');',
      ], { cwd: linked, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      try {
        await once(holder.stdout, 'data');
        const plan = await call<WorktreeDeletionReviewPlan>('plan_worktree_deletion', {
          worktreePath: linked,
        });
        const result = await call<WorktreeDeletionResult>('execute_worktree_deletion', {
          token: plan.token,
        });
        expect(result.failed?.partial).toBe(true);
        expect(result.remaining.map((path) => path.replaceAll('\\', '/')))
          .toEqual([linked.replaceAll('\\', '/')]);
        expect(await readdir(linked)).toEqual([]);
        await new Promise<void>((fulfill, reject) => server.close((error) =>
          error ? reject(error) : fulfill()));
        hosting.close();
        await start();
        await writeFile(join(linked, 'new.txt'), 'created after deletion');
        const blocked = await requestTool('plan_worktree_deletion', { worktreePath: linked });
        expect(blocked.status).toBe(409);
        expect(await readFile(join(linked, 'new.txt'), 'utf8')).toBe('created after deletion');
        await rm(join(linked, 'new.txt'));
        const resumed = await call<WorktreeDeletionReviewPlan>('plan_worktree_deletion', {
          worktreePath: linked,
        });
        holder.stdin.end();
        await once(holder, 'close');
        const cleaned = await call<WorktreeDeletionResult>('execute_worktree_deletion', {
          token: resumed.token,
        });
        expect(cleaned.failed).toBeUndefined();
        expect(cleaned.remaining).toEqual([]);
        await expect(readdir(linked)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await git(main, 'show-ref', '--verify', 'refs/heads/topic')).toBeTruthy();
        expect(await call('list_workspaces')).toEqual({ workspaces: [] });
      } finally {
        if (holder.exitCode === null && holder.signalCode === null) {
          holder.stdin.end();
          await once(holder, 'close');
        }
      }
    },
    30000,
  );

  it('plans scoped worktree deletion and keeps the workspace after executing once',
    async () => {
      /// @case Select one linked checkout, whose dependent project stays in the same workspace.
      /// @expect Preflight is read-only and follows the live baseline; execution removes only
      /// the checked scope and associations, preserves other projects and consumes the token.
      const main = await repository('main');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '-b', 'topic', linked);
      const other = await repository('other');
      const workspace = await call('create_workspace', {
        name: 'Deletion',
        worktreePaths: [linked, other],
        dependencies: [{ fromPath: other, toPath: linked }],
      });
      const project = workspace.projects.find((project) => project.name === 'linked')!;
      await call('update_project', {
        workspaceId: workspace.id,
        projectId: project.id,
        changes: { baseline: { commit: project.baseline!.commit, ref: 'refs/heads/main' } },
      });
      await git(linked, 'commit', '--allow-empty', '-m', 'Merged');
      await git(main, 'update-ref', 'refs/heads/main', await git(linked, 'rev-parse', 'HEAD'));
      const workspaceFile = join(home, 'workspaces', `${workspace.id}.glink-workspace.yaml`);
      const before = await readFile(workspaceFile, 'utf8');
      const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
        workspaceId: workspace.id,
        projectIds: [project.id],
      });
      expect(plan.token).toBeTruthy();
      expect(plan.workspaceId).toBe(workspace.id);
      expect(plan.projectIds).toEqual([project.id]);
      expect(plan.candidates).toHaveLength(1);
      expect(plan.candidates[0].checks).toMatchObject({
        references: { state: PreflightState.ok },
        changes: { state: PreflightState.ok },
        merge: { state: PreflightState.ok },
      });
      expect(plan.candidates[0].merge?.baseline?.merged).toBe(true);
      expect(await readFile(workspaceFile, 'utf8')).toBe(before);
      expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');

      const result = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
        token: plan.token,
      });
      expect(result.deleted.map((path) => path.replaceAll('\\', '/')))
        .toEqual([linked.replaceAll('\\', '/')]);
      expect(result.remaining).toEqual([]);
      expect(result.recordErrors).toEqual([]);
      const remaining = await call('get_workspace', { workspaceId: workspace.id });
      expect(remaining.projects.map((project) => project.name)).toEqual(['other']);
      expect(remaining.connections).toEqual([]);
      expect(await readFile(join(other, 'file.txt'), 'utf8')).toBe('base');
      expect(await git(main, 'branch', '--show-current')).toBe('main');
      await expect(readFile(join(linked, 'file.txt'), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' });
      const replay = await requestTool('execute_workspace_worktree_deletion', {
        token: plan.token,
      });
      expect(replay.status).toBe(409);
    },
    30000,
  );

  it('requires explicit workspace project IDs and refuses repository-only execution tokens',
    async () => {
      /// @case Omit selection, supply empty/foreign IDs or a raw worktree path.
      /// Then attempt execution with a repository-only token.
      /// @expect Reject each request without expanding the scope or deleting any checkout.
      const main = await repository('main');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '-b', 'topic', linked);
      const workspace = await call('create_workspace', { name: 'Scope', worktreePaths: [linked] });
      for (const input of [
        { workspaceId: workspace.id },
        { workspaceId: workspace.id, projectIds: [] },
        { workspaceId: workspace.id, projectIds: [workspace.projects[0].id], worktreePath: main },
      ]) {
        const refused = await requestTool('plan_workspace_worktree_deletion', input);
        expect(refused.status).toBe(400);
      }
      const foreign = await requestTool('plan_workspace_worktree_deletion', {
        workspaceId: workspace.id,
        projectIds: ['foreign-project'],
      });
      expect(foreign.status).toBe(409);
      const response = await fetch(`${origin}/api/worktree-deletion/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ worktreePath: linked }),
      });
      expect(response.status).toBe(200);
      const repositoryPlan = await response.json() as WorktreeDeletionPlan;
      const refused = await requestTool('execute_workspace_worktree_deletion', {
        token: repositoryPlan.token,
      });
      expect(refused.status).toBe(409);
      expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
      expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toHaveLength(1);
    },
    30000,
  );

  it('blocks deletion when another workspace references the worktree', async () => {
    /// @case Two workspaces reference the same linked checkout.
    /// @expect Return the shared reference as an error, keep local/merge checks explicit and
    /// provide no executable deletion token.
    const main = await repository('main');
    const linked = join(directory, 'linked');
    await git(main, 'worktree', 'add', '-b', 'topic', linked);
    const workspace = await call('create_workspace', { name: 'Selected', worktreePaths: [linked] });
    const other = await call('create_workspace', { name: 'Other', worktreePaths: [linked] });
    const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
      workspaceId: workspace.id,
      projectIds: [workspace.projects[0].id],
    });
    expect(plan.token).toBeUndefined();
    expect(plan.candidates[0].checks.references.state).toBe(PreflightState.error);
    expect(plan.candidates[0].checks.references.detail).toContain(other.name);
    expect(plan.candidates[0].checks.changes.state).toBe(PreflightState.ok);
    expect(plan.candidates[0].references).toEqual(expect.arrayContaining([
      expect.objectContaining({ workspaceId: other.id }),
    ]));
    expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
  }, 30000);

  it.each(['HEAD', 'dirty files', 'workspace references'])(
    'revalidates %s and consumes a rejected workspace execution token', async (change) => {
      /// @case After preflight a worktree gains a commit, edits or another workspace reference.
      /// @expect Refuse execution and preserve files/records. The next attempt needs a new plan.
      const main = await repository('main');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '-b', 'topic', linked);
      const workspace = await call('create_workspace', { name: 'Stale', worktreePaths: [linked] });
      const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
        workspaceId: workspace.id,
        projectIds: [workspace.projects[0].id],
      });
      expect(plan.token).toBeTruthy();
      if (change === 'HEAD') {
        await git(linked, 'commit', '--allow-empty', '-m', 'New commit');
      } else if (change === 'dirty files') {
        await writeFile(join(linked, 'untracked.txt'), 'new edits');
      } else {
        await call('create_workspace', { name: 'New reference', worktreePaths: [linked] });
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await requestTool('execute_workspace_worktree_deletion', {
          token: plan.token,
        });
        expect(response.status).toBe(409);
      }
      expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
      expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toHaveLength(1);
    }, 30000,
  );

  it('includes recursive deletion scope and keeps submodule warnings independent', async () => {
    /// @case A selected main repository contains an initialized Git submodule with local edits.
    /// @expect Preview both targets, warn about edits and only the independent main database;
    /// execute the reviewed scope, keep the workspace and preserve the submodule source repo.
    const source = await repository('source');
    const parent = await repository('parent');
    await git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child');
    await git(parent, 'commit', '-am', 'Add child');
    const workspace = await call('create_workspace', {
      name: 'Submodules',
      worktreePaths: [parent],
    });
    const root = workspace.projects.find((project) => project.name === 'parent')!;
    await writeFile(join(parent, 'child', 'local.txt'), 'uncommitted edits');
    const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
      workspaceId: workspace.id,
      projectIds: [root.id],
    });
    expect(plan.token).toBeTruthy();
    expect(plan.candidates).toHaveLength(2);
    const rootReview = plan.candidates.find((candidate) =>
      candidate.projectNames.includes('parent'))!;
    const childReview = plan.candidates.find((candidate) =>
      candidate.projectNames.includes('child'))!;
    expect(rootReview.checks.repository?.state).toBe(PreflightState.warn);
    expect(childReview.checks.repository).toBeUndefined();
    expect(childReview.checks.changes.state).toBe(PreflightState.warn);
    const result = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
      token: plan.token,
    });
    expect(result.deleted).toHaveLength(2);
    expect(result.remaining).toEqual([]);
    expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toEqual([]);
    expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('base');
  }, 30000);

  it.each(['parent', 'all', 'child'])(
    'deletes an uninitialized submodule with %s selected', async (selection) => {
      /// @case A linked checkout has an automatic project for an empty, uninitialized gitlink.
      /// @expect Parent/all selection deletes the closure; child-only removes its placeholder
      /// and record while preserving the parent checkout, source repository and gitlink.
      const source = await repository('source');
      const main = await repository('main');
      await git(main, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child');
      await git(main, 'commit', '-am', 'Add child');
      const linked = join(directory, 'linked');
      await git(main, 'worktree', 'add', '--detach', linked);
      const workspace = await call('create_workspace', {
        name: 'Inactive submodule',
        worktreePaths: [linked],
      });
      expect(workspace.projects).toHaveLength(2);
      expect(await readdir(join(linked, 'child'))).toEqual([]);
      const selected = workspace.projects.filter((project) => selection === 'all'
        || project.name === (selection === 'parent' ? 'linked' : 'child'));
      const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
        workspaceId: workspace.id,
        projectIds: selected.map((project) => project.id),
      });
      expect(plan.token, JSON.stringify(plan.candidates)).toBeTruthy();
      expect(plan.candidates.every((candidate) => !candidate.error)).toBe(true);
      const result = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
        token: plan.token,
      });
      expect(result.failed).toBeUndefined();
      expect(result.remaining).toEqual([]);
      const remaining = await call('get_workspace', { workspaceId: workspace.id });
      expect(remaining.projects.map((project) => project.name))
        .toEqual(selection === 'child' ? ['linked'] : []);
      if (selection === 'child') {
        expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
        expect(await git(linked, 'ls-files', '--stage', '--', 'child')).toContain('160000');
      }
      expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('base');
    }, 30000,
  );

  it.skipIf(process.platform !== 'win32').each(['resume', 'replace', 'private-metadata'])(
    'replans a partially removed worktree after restart: %s', async (action) => {
      /// @case Another process holds a linked checkout as its cwd; Git removes its contents and
      /// registration but cannot remove the directory. Restart Glink before planning again.
      /// @expect Persist the recoverable residue, reject new contents, require a fresh single-use
      /// plan, and finish physical/record cleanup only after the holder releases the directory.
      const main = await repository('main');
      const first = join(directory, 'a-linked');
      const linked = join(directory, 'b-linked');
      const last = join(directory, 'c-linked');
      await git(main, 'worktree', 'add', '--detach', first);
      await git(main, 'worktree', 'add', '--detach', linked);
      await git(main, 'worktree', 'add', '--detach', last);
      const workspace = await call('create_workspace', {
        name: 'Occupied',
        worktreePaths: [first, linked, last],
      });
      let projectIds = workspace.projects.map((project) => project.id);
      const heldPath = action === 'private-metadata'
        ? await git(linked, 'rev-parse', '--absolute-git-dir')
        : linked;
      const holder = spawn(process.execPath, ['-e',
        'process.stdin.resume(); process.stdout.write(\'ready\');',
      ], { cwd: heldPath, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      try {
        await once(holder.stdout, 'data');
        const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
          workspaceId: workspace.id,
          projectIds,
        });
        const result = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
          token: plan.token,
        });
        expect(result.failed?.path.replaceAll('\\', '/')).toBe(linked.replaceAll('\\', '/'));
        expect(result.deleted.map((path) => path.replaceAll('\\', '/')))
          .toEqual([first.replaceAll('\\', '/')]);
        expect(result.failed?.partial).toBe(true);
        expect(result.remaining.map((path) => path.replaceAll('\\', '/')))
          .toEqual([linked, last].map((path) => path.replaceAll('\\', '/')));
        expect(await readFile(join(last, 'file.txt'), 'utf8')).toBe('base');
        expect(await readdir(heldPath)).toEqual([]);
        if (action === 'private-metadata') {
          await expect(readdir(linked)).rejects.toMatchObject({ code: 'ENOENT' });
          await mkdir(linked);
        }
        expect(await git(main, 'worktree', 'list', '--porcelain'))
          .not.toContain(linked.replaceAll('\\', '/'));
        await new Promise<void>((fulfill, reject) => server.close((error) =>
          error ? reject(error) : fulfill()));
        hosting.close();
        await start();
        const remaining = await call('get_workspace', { workspaceId: workspace.id });
        expect(remaining.projects).toHaveLength(2);
        projectIds = remaining.projects.map((project) => project.id);

        await writeFile(join(linked, 'new.txt'), 'created after deletion');
        const blocked = await call<WorkspaceWorktreeDeletionPlan>(
          'plan_workspace_worktree_deletion', { workspaceId: workspace.id, projectIds },
        );
        expect(blocked.token).toBeUndefined();
        expect(await readFile(join(linked, 'new.txt'), 'utf8')).toBe('created after deletion');
        await rm(join(linked, 'new.txt'));
        if (action === 'private-metadata') {
          await rm(linked, { recursive: true });
        }
        const resumed = await call<WorkspaceWorktreeDeletionPlan>(
          'plan_workspace_worktree_deletion', { workspaceId: workspace.id, projectIds },
        );
        expect(resumed.token, JSON.stringify(resumed.candidates)).toBeTruthy();
        holder.stdin.end();
        await once(holder, 'close');
        if (action === 'replace') {
          await rm(linked, { recursive: true });
          await mkdir(linked);
          const refused = await requestTool('execute_workspace_worktree_deletion', {
            token: resumed.token,
          });
          expect(refused.status).toBe(409);
          const rechecked = await call<WorkspaceWorktreeDeletionPlan>(
            'plan_workspace_worktree_deletion', { workspaceId: workspace.id, projectIds },
          );
          expect(rechecked.token).toBeUndefined();
          expect(await readdir(linked)).toEqual([]);
          expect(await readFile(join(last, 'file.txt'), 'utf8')).toBe('base');
          return;
        }
        const cleaned = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
          token: resumed.token,
        });
        expect(cleaned.failed).toBeUndefined();
        expect(cleaned.remaining).toEqual([]);
        expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toEqual([]);
        await expect(readdir(linked)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(main, 'file.txt'), 'utf8')).toBe('base');
      } finally {
        if (holder.exitCode === null && holder.signalCode === null) {
          holder.stdin.end();
          await once(holder, 'close');
        }
      }
    }, 30000,
  );

  it('does not classify a missing Git marker as an uninitialized submodule', async () => {
    /// @case A registered linked checkout loses its .git file without a Glink deletion attempt.
    /// @expect Refuse deletion instead of treating arbitrary missing metadata as a submodule
    /// or recoverable residue, and preserve the checkout's files and project record.
    const main = await repository('main');
    const linked = join(directory, 'linked');
    await git(main, 'worktree', 'add', '--detach', linked);
    const workspace = await call('create_workspace', { name: 'Broken', worktreePaths: [linked] });
    await rm(join(linked, '.git'));
    const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
      workspaceId: workspace.id,
      projectIds: workspace.projects.map((project) => project.id),
    });
    expect(plan.token).toBeUndefined();
    expect(plan.candidates[0].error).toBeTruthy();
    expect(await readFile(join(linked, 'file.txt'), 'utf8')).toBe('base');
    expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toHaveLength(1);
  }, 30000);

  it.skipIf(process.platform !== 'win32')('recovers while submodule metadata stays with its parent',
    async () => {
      /// @case Recursive deletion empties an occupied submodule, leaving its Git data in
      /// the parent repository. Its .git marker is already gone when preflight runs again.
      /// @expect Recognize the original partial deletion rather than an ordinary inactive
      /// submodule, then finish the approved closure after releasing the directory.
      const source = await repository('source');
      const parent = await repository('parent');
      await git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child');
      await git(parent, 'commit', '-am', 'Add child');
      const child = join(parent, 'child');
      const workspace = await call('create_workspace', { name: 'Nested', worktreePaths: [parent] });
      const projectIds = workspace.projects.map((project) => project.id);
      const holder = spawn(process.execPath, ['-e',
        'process.stdin.resume(); process.stdout.write(\'ready\');',
      ], { cwd: child, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      try {
        await once(holder.stdout, 'data');
        const plan = await call<WorkspaceWorktreeDeletionPlan>('plan_workspace_worktree_deletion', {
          workspaceId: workspace.id,
          projectIds,
        });
        const result = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
          token: plan.token,
        });
        expect(await readdir(child)).toEqual([]);
        expect(result.failed?.partial).toBe(true);
        holder.stdin.end();
        await once(holder, 'close');
        const resumed = await call<WorkspaceWorktreeDeletionPlan>(
          'plan_workspace_worktree_deletion', { workspaceId: workspace.id, projectIds },
        );
        expect(resumed.token, JSON.stringify(resumed.candidates)).toBeTruthy();
        const childReview = resumed.candidates.find((candidate) =>
          candidate.projectNames.includes('child'))!;
        expect(childReview.checks.merge.state).toBe(PreflightState.note);
        const cleaned = await call<WorktreeDeletionResult>('execute_workspace_worktree_deletion', {
          token: resumed.token,
        });
        expect(cleaned.failed).toBeUndefined();
        expect(cleaned.remaining).toEqual([]);
        expect((await call('get_workspace', { workspaceId: workspace.id })).projects).toEqual([]);
        expect(await readFile(join(source, 'file.txt'), 'utf8')).toBe('base');
      } finally {
        if (holder.exitCode === null && holder.signalCode === null) {
          holder.stdin.end();
          await once(holder, 'close');
        }
      }
    },
    30000,
  );

  it('rejects invalid arguments, cycles and manual submodule disconnection', async () => {
    /// @case Tool calls attempt invalid patches and edits that violate workspace graph invariants.
    /// @expect Errors reach the caller and leave the saved document unchanged.
    const parent = await repository('parent');
    const source = await repository('source');
    await git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child');

    const workspace = await call('create_workspace', {
      name: 'MCP',
      worktreePaths: [parent],
    });

    const [root, child] = workspace.projects;
    const preserved = await call('update_project', {
      workspaceId: workspace.id,
      projectId: root.id,
      changes: { manualDependencyIds: [] },
    });

    expect(preserved.connections).toEqual(workspace.connections);

    const saved = preserved;
    const cyclicDependencies = await requestTool('update_project', {
      workspaceId: workspace.id,
      projectId: child.id,
      changes: { manualDependencyIds: [root.id] },
    });

    expect(cyclicDependencies.status).toBe(400);

    const submoduleRemoval = await requestTool('remove_project', {
      workspaceId: workspace.id,
      projectId: child.id,
    });

    expect(submoduleRemoval.status).toBe(409);

    const unknownProjectField = await requestTool('update_project', {
      workspaceId: workspace.id,
      projectId: root.id,
      changes: { checkout: 'main' },
    });

    expect(unknownProjectField.status).toBe(400);

    const emptyChanges = await requestTool('update_project', {
      workspaceId: workspace.id,
      projectId: root.id,
      changes: {},
    });

    expect(emptyChanges.status).toBe(400);

    const missingWorkspace = await requestTool('get_workspace', {
      workspaceId: '../unknown',
    });

    expect(missingWorkspace.status).toBe(404);

    const unchangedWorkspace = await call('get_workspace', { workspaceId: workspace.id });
    expect(unchangedWorkspace).toEqual(saved);
  }, 20000);
});
