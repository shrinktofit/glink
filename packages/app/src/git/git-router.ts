import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Context } from 'hono';
import {
  commitGraphLimit,
  GitIndexAction,
  gitIndexHunkInputSchema,
  gitIndexSelectionInputSchema,
  gitFetchInputSchema,
  gitPushTargetSchema,
  gitPushInputSchema,
  type GitPushEvent,
  gitCheckoutBranchInputSchema,
  gitCreateBranchInputSchema,
  gitReplayTargetSchema,
  gitReplayInputSchema,
  gitResetInputSchema,
  type GitReplayEvent,
  gitConflictSaveSchema,
  gitOperationInputSchema,
  gitOperationMessageSchema,
  gitDiscardInputSchema,
  gitCommitInputSchema,
  GitImageMediaType,
  gitSquashTargetSchema,
  gitSquashInputSchema,
  type GitOperationEvent,
} from '@glink/protocol/git';
import { pullRequestIdSchema } from '@glink/protocol/git-hosting';
import type { GitHostingService } from './git-hosting-service.ts';
import { checkoutDetached, prepareCheckout } from './checkout.ts';
import { checkoutBranch, createBranch } from './branches.ts';
import { prepareReplay, replayCommits } from './replay.ts';
import { prepareReset, resetHead } from './reset.ts';
import { readCommits } from './read-commits.ts';
import { fetchRepository } from './fetch.ts';
import { readPushOptions, previewPush, pushBranch } from './push.ts';
import type { RequestTasks } from '../request-tasks.ts';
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
import { readJson, streamJson } from '../http-responses.ts';
import { saveConflict } from './conflicts.ts';
import { runGitOperation } from './operation.ts';
import { submitGitEditorMessage } from './git-editor.ts';
import { discardChanges } from './discard.ts';
import { prepareSquash, squashCommits } from './squash.ts';
import { readWorktreeFile } from './file-content.ts';
import { runGit } from './run-git.ts';
import { z } from 'zod';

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

export function createGitRouter(hosting: GitHostingService, tasks: RequestTasks) {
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

  router.post('/checkout-branch', async (c) => {
    const body = await gitInput(c);
    const input = gitCheckoutBranchInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid branch checkout request.' });
    }
    return c.json(await checkoutBranch(body.repoPath, input.data));
  });

  router.post('/create-branch', async (c) => {
    const body = await gitInput(c);
    const input = gitCreateBranchInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid branch creation request.' });
    }
    return c.json(await createBranch(body.repoPath, input.data));
  });

  router.post('/replay/preview', async (c) => {
    const body = await gitInput(c);
    const input = gitReplayTargetSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid commit replay request.' });
    }
    return c.json(await prepareReplay(body.repoPath, input.data, c.req.raw.signal));
  });

  router.post('/replay', async (c) => {
    const body = await gitInput(c);
    const input = gitReplayInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid commit replay request.' });
    }
    return streamJson<GitReplayEvent>(c, tasks, async (send) => {
      const result = await replayCommits(body.repoPath, input.data, send);
      send({ result });
    });
  });

  router.post('/squash/preview', async (c) => {
    const body = await gitInput(c);
    const input = gitSquashTargetSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Select between 2 and 500 commits to squash.' });
    }
    return c.json(await prepareSquash(body.repoPath, input.data, c.req.raw.signal));
  });

  router.post('/squash', async (c) => {
    const body = await gitInput(c);
    const input = gitSquashInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid squash request.' });
    }
    return streamJson<GitOperationEvent>(c, tasks, async (send) => {
      send({ result: await squashCommits(body.repoPath, input.data, send) });
    });
  });

  router.get('/reset-plan', async (c) => {
    return c.json(await prepareReset(repositoryPath(c), commitSha(c, 'target'), c.req.raw.signal));
  });

  router.post('/reset', async (c) => {
    const body = await gitInput(c);
    const input = gitResetInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid reset request.' });
    }
    return c.json(await resetHead(body.repoPath, input.data));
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

  router.get('/push-options', async (c) => {
    const branch = c.req.query('branch');
    if (!branch) {
      throw new HTTPException(400, { message: 'A local branch is required.' });
    }
    return c.json(await readPushOptions(repositoryPath(c), branch, c.req.raw.signal));
  });

  router.post('/push-preview', async (c) => {
    const body = await gitInput(c);
    const input = gitPushTargetSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid push target.' });
    }
    return c.json(await previewPush(body.repoPath, input.data, c.req.raw.signal));
  });

  router.post('/push', async (c) => {
    const body = await gitInput(c);
    const input = gitPushInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid push request.' });
    }
    return streamJson<GitPushEvent>(c, tasks, async (send) => {
      const result = await pushBranch(body.repoPath, input.data, (progress) => send({ progress }));
      send({ result });
    });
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

  router.get('/image', async (c) => {
    const mediaType = z.enum(GitImageMediaType).safeParse(c.req.query('mediaType'));
    const blob = c.req.query('blob');
    const path = c.req.query('path');
    if (!mediaType.success || !!blob === !!path
      || (blob && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(blob))) {
      throw new HTTPException(400, { message: 'An image type and one file source are required.' });
    }
    const repoPath = repositoryPath(c);
    const signal = c.req.raw.signal;
    let bytes: Uint8Array;
    if (blob) {
      bytes = await runGit(repoPath, ['cat-file', 'blob', blob], { signal, encoding: 'buffer' });
    } else {
      const file = await readWorktreeFile(repoPath, path!, signal);
      if (!file.mode.startsWith('100')) {
        throw new HTTPException(400, { message: 'Select a regular image file.' });
      }
      bytes = file.bytes;
    }
    c.header('Content-Type', mediaType.data);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', 'default-src \'none\'; sandbox');
    return c.body(new Uint8Array(bytes));
  });

  router.post('/index', async (c) => {
    const body = await gitInput(c);
    if (typeof body.path !== 'string' || !body.path
      || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
      throw new HTTPException(400, { message: 'path and a valid index action are required.' });
    }
    return c.json(await changeIndex(body.repoPath, body.path, body.action));
  });

  router.post('/discard', async (c) => {
    const body = await gitInput(c);
    const input = gitDiscardInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'File paths are required to discard changes.' });
    }
    return c.json(await discardChanges(body.repoPath, input.data));
  });

  router.post('/conflict', async (c) => {
    const body = await gitInput(c);
    const input = gitConflictSaveSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid conflict resolution request.' });
    }
    return c.json(await saveConflict(body.repoPath, input.data));
  });

  router.post('/operation', async (c) => {
    const body = await gitInput(c);
    const input = gitOperationInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid Git operation request.' });
    }
    return streamJson<GitOperationEvent>(c, tasks, async (send, signal) => {
      send({ result: await runGitOperation(body.repoPath, input.data, send, signal) });
    });
  });

  router.post('/operation-message', async (c) => {
    const input = gitOperationMessageSchema.safeParse(await readJson<unknown>(c));
    if (!input.success) {
      throw new HTTPException(400, { message: 'Invalid Git editor message.' });
    }
    submitGitEditorMessage(input.data);
    return c.json({});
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
    const input = gitCommitInputSchema.safeParse(body);
    if (!input.success) {
      throw new HTTPException(400, {
        message: 'Enter a commit message or append to the last commit.',
      });
    }
    await commitWorktree(body.repoPath, input.data);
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
