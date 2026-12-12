import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  GitIndexAction,
  gitIndexHunkInputSchema,
  gitIndexSelectionInputSchema,
  commitMergeInputSchema,
  type BranchDeletionEvent,
  type WorktreePreflightEvent,
  type WorktreeDeletionEvent,
  type CommitMergeEvent,
} from '@glink/protocol/git';
import type {
  CreateWorkspaceInput,
  UpdateProjectInput,
  WorkspaceCommitInput,
  PatchProjectInput,
} from '@glink/protocol/workspace';
import { executeWorkspaceTool } from '../tools/workspace-tools.ts';
import { WorktreeDeletionService } from './worktree-deletion-service.ts';
import { BranchDeletionService } from './branch-deletion-service.ts';
import { readFileDiff } from '../git/worktree.ts';
import { requireRegisteredWorktree } from './workspace-git.ts';
import { changeWorkspaceIndex } from './workspace-index.ts';
import { createRequestRouter } from '../api-router.ts';
import type { GitHostingService } from '../git/git-hosting-service.ts';
import { commitWorkspace, workspaceHistory, workspaceStatuses } from './workspace-operations.ts';
import { WorkspaceStore } from './workspace-store.ts';
import { WorkspaceError } from './workspace-error.ts';
import { readBaselineComparison, readProjectReferences } from './project-references.ts';
import { readJson, streamJson } from '../http-responses.ts';
import { CommitMergeService } from '../git/commit-merge-service.ts';
import { z } from 'zod';
import { createShellRouter } from '../shell-router.ts';

export async function createGlinkRouter(options: {
  glinkHome: string;
  gitHosting: GitHostingService;
}) {
  const store = await WorkspaceStore.open(options.glinkHome);
  const merges = new CommitMergeService(options.gitHosting);
  const deletion = new WorktreeDeletionService(store, merges);
  const branchDeletion = new BranchDeletionService(store, merges);
  const { router, tasks } = createRequestRouter(options.gitHosting);
  const limit = bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({ error: 'Request body is too large.' }, 413),
  });

  router.route('/shell', createShellRouter(options.glinkHome));

  const branches = new Hono();
  branches.use('*', limit);

  branches.post('/execute', async (c) => {
    const input = await readJson<{ token?: unknown } | undefined>(c);
    if (typeof input?.token !== 'string' || !input.token) {
      throw new WorkspaceError('A confirmation token is required.');
    }
    return c.json(await branchDeletion.delete(input.token));
  });

  branches.post('/merge-check', async (c) => {
    const { token, ...options } = commitMergeInputSchema.parse(await readJson<unknown>(c));
    return c.json(await branchDeletion.checkMerge(token, options, c.req.raw.signal));
  });

  branches.post('/preflight', async (c) => {
    const input = await readJson<{ repoPath?: unknown; branch?: unknown } | undefined>(c);
    if (typeof input?.repoPath !== 'string' || !input.repoPath
      || typeof input.branch !== 'string' || !input.branch) {
      throw new WorkspaceError('repoPath and branch are required.');
    }
    const { repoPath, branch } = input;
    return streamJson<BranchDeletionEvent>(c, tasks, async (send, signal) => {
      const plan = await branchDeletion.plan(
        repoPath, branch, (progress) => send({ progress }), signal,
      );
      send({ plan });
    });
  });

  router.route('/branch-deletion', branches);

  const removals = new Hono();
  removals.use('*', limit);

  removals.post('/merge-check', async (c) => {
    const { token, path, ...options } = commitMergeInputSchema.extend({
      path: z.string().min(1),
    }).parse(await readJson<unknown>(c));
    if (c.req.header('Accept')?.includes('application/x-ndjson')) {
      return streamJson<CommitMergeEvent>(c, tasks, async (send, signal) => {
        const result = await deletion.checkMerge(
          token, path, options, signal, (local) => send({ result: local }),
        );
        send({ result });
      });
    }
    return c.json(await deletion.checkMerge(token, path, options, c.req.raw.signal));
  });

  removals.post('/preflight', async (c) => {
    const input = await readJson<{ worktreePath: string }>(c);
    return streamJson<WorktreePreflightEvent>(c, tasks, async (send, signal) => {
      const plan = await deletion.plan(
        input.worktreePath,
        (progress) => send({ progress }),
        signal,
      );
      send({ plan });
    });
  });

  removals.post('/plan', async (c) => {
    const input = await readJson<{ worktreePath: string }>(c);
    return c.json(await deletion.plan(input.worktreePath));
  });

  removals.post('/execute', async (c) => {
    const input = await readJson<{ token: string }>(c);
    if (c.req.header('Accept')?.includes('application/x-ndjson')) {
      return streamJson<WorktreeDeletionEvent>(c, tasks, async (send) => {
        const result = await deletion.safeDeleteWorktree(input.token,
          (progress) => send({ progress }));
        send({ result });
      });
    }
    return c.json(await deletion.safeDeleteWorktree(input.token));
  });

  removals.post('/cleanup', async (c) => {
    const input = await readJson<{ token: string }>(c);
    return c.json(await deletion.retryRecordCleanup(input.token));
  });

  router.route('/worktree-deletion', removals);

  const tools = new Hono();
  tools.use('*', limit);

  tools.post('/:name', async (c) => {
    const input = await readJson<unknown>(c);
    return c.json(await tasks.track(executeWorkspaceTool(
      { store, deletion, signal: c.req.raw.signal }, c.req.param('name'), input,
    )));
  });

  tools.post('/', async (c) => {
    return c.json(await tasks.track(executeWorkspaceTool(
      { store, deletion, signal: c.req.raw.signal }, '', await readJson<unknown>(c),
    )));
  });

  router.route('/tools', tools);

  router.get('/glink/state', async (c) => {
    return c.json(await store.catalog());
  });

  async function requestedProjects(id: string, projectIds: readonly string[]) {
    const document = await store.get(id);
    const ids = [...new Set(projectIds)];
    const projects = ids.length ? ids.map((id) => store.project(document, id)) : document.projects;
    return { document, projects };
  }

  async function requestedProject(id: string, projectId: string) {
    const project = store.project(await store.get(id), projectId);
    await requireRegisteredWorktree(project);
    return project;
  }

  const workspaces = new Hono();
  workspaces.use('*', limit);

  workspaces.post('/', async (c) => {
    return c.json(await store.create(await readJson<CreateWorkspaceInput>(c)));
  });

  workspaces.get('/:id', async (c) => {
    return c.json(await store.synchronize(c.req.param('id')));
  });

  workspaces.delete('/:id', async (c) => {
    await store.remove(c.req.param('id'), c.req.query('onlyIfEmpty') === 'true');
    return c.json({});
  });

  workspaces.get('/:id/worktree-deletion', async (c) => {
    return c.json(await deletion.inspectWorkspace(
      c.req.param('id'), c.req.raw.signal, c.req.queries('projectId'),
    ));
  });

  workspaces.post('/:id/worktree-deletion/plan', async (c) => {
    const input = await readJson<{ token: string; worktreePaths: string[] }>(c);
    if (typeof input?.token !== 'string' || !Array.isArray(input.worktreePaths)
      || input.worktreePaths.some((path) => typeof path !== 'string' || !path)) {
      throw new WorkspaceError('A confirmation token and worktree paths are required.');
    }
    return c.json(deletion.planWorkspace(c.req.param('id'), input.token, input.worktreePaths));
  });

  const projects = new Hono().basePath('/:id/projects');

  projects.post('/', async (c) => {
    const input = await readJson<{ worktreePath: string; parentId?: string }>(c);
    return c.json(await store.addProject(c.req.param('id'), input.worktreePath, input.parentId));
  });

  projects.get('/:projectId/references', async (c) => {
    const project = await requestedProject(c.req.param('id'), c.req.param('projectId'));
    return c.json(await readProjectReferences(project, c.req.raw.signal));
  });

  projects.get('/:projectId/baseline-comparison', async (c) => {
    const project = await requestedProject(c.req.param('id'), c.req.param('projectId'));
    return c.json(await readBaselineComparison(project, {
      commit: c.req.query('commit') ?? '',
      ref: c.req.query('ref') ?? '',
    }, c.req.raw.signal));
  });

  projects.post('/:projectId/enabled', async (c) => {
    const input = await readJson<Pick<PatchProjectInput, 'enabled' | 'confirmDisable'>>(c);
    if (typeof input.enabled !== 'boolean') {
      throw new WorkspaceError('enabled must be a boolean.');
    }
    return c.json(await store.patchProject(c.req.param('id'), c.req.param('projectId'), input));
  });

  projects.patch('/:projectId', async (c) => {
    const input = await readJson<UpdateProjectInput>(c);
    return c.json(await store.updateProject(c.req.param('id'), c.req.param('projectId'), input));
  });

  projects.delete('/:projectId', async (c) => {
    return c.json(await store.removeProject(c.req.param('id'), c.req.param('projectId')));
  });

  workspaces.route('/', projects);

  workspaces.get('/:id/status', async (c) => {
    const { document, projects } = await requestedProjects(
      c.req.param('id'), c.req.queries('projectId') ?? [],
    );
    return c.json(await workspaceStatuses(document, projects, c.req.raw.signal));
  });

  workspaces.get('/:id/commits', async (c) => {
    const { projects } = await requestedProjects(
      c.req.param('id'),
      c.req.queries('projectId') ?? [],
    );
    return c.json(await workspaceHistory(projects, c.req.raw.signal));
  });

  workspaces.post('/:id/commit', async (c) => {
    const input = await readJson<WorkspaceCommitInput>(c);
    return c.json(await commitWorkspace(store, c.req.param('id'), input));
  });

  workspaces.get('/:id/diff', async (c) => {
    const project = await requestedProject(c.req.param('id'), c.req.query('projectId') ?? '');
    return c.json(await readFileDiff(
      project.worktreePath,
      c.req.query('path') ?? '',
      c.req.query('staged') === 'true',
      c.req.raw.signal,
    ));
  });

  workspaces.post('/:id/index-all', async (c) => {
    const input = await readJson<{
      projectId: string;
      action: GitIndexAction;
      directory?: string;
    }>(c);
    if (!Object.values(GitIndexAction).includes(input.action)) {
      throw new WorkspaceError('Invalid index action.');
    }
    if (input.directory !== undefined
      && (typeof input.directory !== 'string' || !input.directory)) {
      throw new WorkspaceError('Invalid directory.');
    }
    const result = await changeWorkspaceIndex(
      store,
      c.req.param('id'),
      input.projectId,
      (index, blockers) => index.changeAll(input.action, input.directory, blockers),
    );
    return c.json(result);
  });

  workspaces.post('/:id/index-hunk', async (c) => {
    const body = await readJson<Record<string, unknown>>(c);
    const input = gitIndexHunkInputSchema.safeParse(body);
    if (!input.success || typeof body.projectId !== 'string' || !body.projectId) {
      throw new WorkspaceError('Invalid hunk index request.');
    }
    const result = await changeWorkspaceIndex(
      store,
      c.req.param('id'),
      body.projectId,
      (index, blockers) => index.changeHunk(input.data, blockers),
    );
    return c.json(result);
  });

  workspaces.post('/:id/index-selection', async (c) => {
    const body = await readJson<Record<string, unknown>>(c);
    const input = gitIndexSelectionInputSchema.safeParse(body);
    if (!input.success || typeof body.projectId !== 'string' || !body.projectId) {
      throw new WorkspaceError('Invalid selection index request.');
    }
    return c.json(await changeWorkspaceIndex(
      store,
      c.req.param('id'),
      body.projectId,
      (index, blockers) => index.changeSelection(input.data, blockers),
    ));
  });

  workspaces.post('/:id/index-paths', async (c) => {
    const input = await readJson<{
      projectId: string;
      paths: string[];
      action: GitIndexAction;
    }>(c);
    if (!Object.values(GitIndexAction).includes(input.action)
      || !Array.isArray(input.paths) || !input.paths.length
      || !input.paths.every((path) => typeof path === 'string' && path.length > 0)) {
      throw new WorkspaceError('paths and a valid index action are required.');
    }
    const result = await changeWorkspaceIndex(
      store,
      c.req.param('id'),
      input.projectId,
      (index, blockers) => index.changePaths(input.paths, input.action, blockers),
    );
    return c.json(result);
  });

  workspaces.post('/:id/index', async (c) => {
    const input = await readJson<{ projectId: string; path: string; action: GitIndexAction }>(c);
    if (!Object.values(GitIndexAction).includes(input.action)) {
      throw new WorkspaceError('Invalid index action.');
    }
    const result = await changeWorkspaceIndex(
      store,
      c.req.param('id'),
      input.projectId,
      (index, blockers) => index.change(input.path, input.action, blockers),
    );
    return c.json(result);
  });

  router.route('/workspaces', workspaces);

  return { router, tasks };
}
