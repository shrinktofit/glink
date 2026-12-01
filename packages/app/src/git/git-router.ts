import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Context } from 'hono';
import {
  commitGraphLimit,
  GitIndexAction,
  gitIndexHunkInputSchema,
  gitIndexSelectionInputSchema,
  gitFetchInputSchema,
} from '@glink/protocol/git';
import { pullRequestIdSchema } from '@glink/protocol/git-hosting';
import type { GitHostingService } from './git-hosting-service.ts';
import { checkoutDetached, prepareCheckout } from './checkout.ts';
import { readCommits } from './read-commits.ts';
import { fetchRepository } from './fetch.ts';
import { readRepositoryOverview } from './repository-overview.ts';
import { readWorktreeModification } from './read-changes.ts';
import {
  readCommitDetail,
  readCommitDiff,
  readCommitFiles,
  readCommitFileContent,
} from './commit-detail.ts';
import {
  changeAllIndex,
  changeIndex,
  changeIndexPaths,
  commitWorktree,
  readFileDiff,
  readWorktreeStatus,
  GitIndexTransaction,
} from './worktree.ts';
import { readJson } from '../http-responses.ts';

async function gitInput(c: Context): Promise<Record<string, unknown> & { repoPath: string }> {
  if (c.req.header('Content-Type')?.split(';')[0] !== 'application/json') {
    throw new HTTPException(415, { message: 'Expected application/json.' });
  }
  const input = await readJson<unknown>(c);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HTTPException(400, { message: 'Invalid JSON request.' });
  }
  const body = input as Record<string, unknown>;
  if (typeof body.repoPath !== 'string' || !body.repoPath) {
    throw new HTTPException(400, { message: 'repoPath is required.' });
  }
  return { ...body, repoPath: body.repoPath };
}

export function createGitRouter(hosting: GitHostingService) {
  const router = new Hono();

  router.get('/pull-request-links', async (c) => {
    const ids = c.req.queries('id') ?? [];
    if (!ids.length || ids.length > 500
      || !ids.every((id) => pullRequestIdSchema.safeParse(id).success)) {
      throw new HTTPException(400, { message: 'Between 1 and 500 positive PR IDs are required.' });
    }
    return c.json(await hosting.pullRequestLinks(repositoryPath(c), ids, c.req.raw.signal));
  });

  router.get('/checkout-plan', async (c) => {
    const target = c.req.query('target');
    if (!target || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(target)) {
      throw new HTTPException(400, { message: 'A full target commit SHA is required.' });
    }
    return c.json(await prepareCheckout(
      repositoryPath(c), target.toLowerCase(), c.req.raw.signal,
    ));
  });

  router.post('/checkout-detached', async (c) => {
    const body = await gitInput(c);
    const expected = body.expected as Record<string, unknown> | undefined;
    if (typeof body.target !== 'string'
      || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(body.target)
      || !expected || typeof expected !== 'object' || Array.isArray(expected)
      || (expected.head !== undefined && (typeof expected.head !== 'string'
        || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(expected.head)))
      || (expected.branch !== undefined
        && (typeof expected.branch !== 'string' || !expected.branch))
      || (body.backupBranch !== undefined && typeof body.backupBranch !== 'string')) {
      throw new HTTPException(400, {
        message: 'A target commit and expected HEAD state are required.',
      });
    }
    return c.json(await checkoutDetached(body.repoPath, {
      target: body.target.toLowerCase(),
      expected: { head: expected.head, branch: expected.branch },
      backupBranch: body.backupBranch,
    }));
  });

  router.post('/fetch', async (c) => {
    const body = await gitInput(c);
    const input = gitFetchInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid fetch request.' });
    }
    await fetchRepository(body.repoPath, input.data);
    return c.json({});
  });

  router.get('/overview', async (c) => {
    return c.json(await readRepositoryOverview(repositoryPath(c)));
  });

  router.get('/commit-detail', async (c) => {
    const base = c.req.query('base') === undefined ? undefined : commitSha(c, 'base');
    return c.json(await readCommitDetail(
      repositoryPath(c), commitSha(c), base, c.req.raw.signal,
    ));
  });

  router.get('/commit-files', async (c) => {
    return c.json(await readCommitFiles(repositoryPath(c), commitSha(c)));
  });

  router.get('/commit-file', async (c) => {
    return c.json(await readCommitFileContent(repositoryPath(c), commitSha(c), filePath(c)));
  });

  router.get('/commit-diff', async (c) => {
    const base = c.req.query('base') === undefined ? undefined : commitSha(c, 'base');
    return c.json(await readCommitDiff(
      repositoryPath(c), commitSha(c), filePath(c), base, c.req.raw.signal,
    ));
  });

  router.get('/commits', async (c) => {
    const limit = Number(c.req.query('limit') ?? commitGraphLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > commitGraphLimit) {
      throw new HTTPException(400, { message: `limit must be between 1 and ${commitGraphLimit}.` });
    }
    return c.json({ commits: await readCommits(repositoryPath(c), limit) });
  });

  router.get('/status', async (c) => {
    return c.json(await readWorktreeStatus(repositoryPath(c), c.req.raw.signal));
  });

  router.get('/modification', async (c) => {
    return c.json(await readWorktreeModification(repositoryPath(c), c.req.raw.signal));
  });

  router.get('/diff', async (c) => {
    const staged = c.req.query('staged');
    if (staged !== 'true' && staged !== 'false') {
      throw new HTTPException(400, { message: 'path and staged are required.' });
    }
    return c.json(await readFileDiff(
      repositoryPath(c), filePath(c), staged === 'true', c.req.raw.signal,
    ));
  });

  router.post('/index', async (c) => {
    const body = await gitInput(c);
    if (typeof body.path !== 'string' || !body.path
      || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
      throw new HTTPException(400, { message: 'path and a valid index action are required.' });
    }
    return c.json(await changeIndex(body.repoPath, body.path, body.action));
  });

  router.post('/index-hunk', async (c) => {
    const body = await gitInput(c);
    const input = gitIndexHunkInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid hunk index request.' });
    }
    return c.json(await GitIndexTransaction.run(body.repoPath, (index) =>
      index.changeHunk(input.data)));
  });

  router.post('/index-selection', async (c) => {
    const body = await gitInput(c);
    const input = gitIndexSelectionInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid selection index request.' });
    }
    return c.json(await GitIndexTransaction.run(body.repoPath, (index) =>
      index.changeSelection(input.data)));
  });

  router.post('/index-paths', async (c) => {
    const body = await gitInput(c);
    if (!Array.isArray(body.paths) || !body.paths.length
      || !body.paths.every((path) => typeof path === 'string' && path.length > 0)
      || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
      throw new HTTPException(400, { message: 'paths and a valid index action are required.' });
    }
    return c.json(await changeIndexPaths(body.repoPath, body.paths, body.action));
  });

  router.post('/index-all', async (c) => {
    const body = await gitInput(c);
    if ((body.directory !== undefined
      && (typeof body.directory !== 'string' || !body.directory))
    || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
      throw new HTTPException(400, { message: 'Invalid index action or directory.' });
    }
    return c.json(await changeAllIndex(body.repoPath, body.action, body.directory));
  });

  router.post('/commit', async (c) => {
    const body = await gitInput(c);
    if (typeof body.message !== 'string' || !body.message.trim()
      || typeof body.amend !== 'boolean') {
      throw new HTTPException(400, { message: 'message and amend are required.' });
    }
    await commitWorktree(body.repoPath, { message: body.message, amend: body.amend });
    return c.json({});
  });

  return router;
}

function repositoryPath(c: Context) {
  const path = c.req.query('repoPath');
  if (!path) {
    throw new HTTPException(400, { message: 'repoPath is required.' });
  }
  return path;
}

function commitSha(c: Context, field = 'sha') {
  const sha = c.req.query(field);
  if (!sha || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)) {
    throw new HTTPException(400, { message: 'A full commit SHA is required.' });
  }
  return sha;
}

function filePath(c: Context) {
  const path = c.req.query('path');
  if (!path) {
    throw new HTTPException(400, { message: 'path is required.' });
  }
  return path;
}
