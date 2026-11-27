import { readRequestSignal } from '../read-request-signal.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Buffer } from 'node:buffer';
import {
  commitDetailPath,
  commitDiffPath,
  commitFilesPath,
  commitFilePath,
  commitGraphLimit,
  commitGraphPath,
  fileDiffPath,
  gitCommitPath,
  gitIndexPath,
  gitIndexPathsPath,
  gitIndexAllPath,
  GitIndexAction,
  worktreeStatusPath,
  repositoryOverviewPath,
  gitCheckoutPlanPath,
  gitCheckoutDetachedPath,
} from '@glink/protocol/git';
import { checkoutDetached, GitCheckoutError, prepareCheckout } from './checkout.ts';
import { readCommits } from './read-commits.ts';
import { readRepositoryOverview } from './repository-overview.ts';
import {
  readCommitDetail,
  readCommitDiff,
  readCommitFiles,
  readCommitFileContent,
} from './commit-detail.ts';
import { GitIndexLockedError } from './git-index-locked-error.ts';
import { GitSubmoduleDirtyError } from './git-submodule-dirty-error.ts';
import {
  changeAllIndex,
  changeIndex,
  changeIndexPaths,
  commitWorktree,
  readFileDiff,
  readWorktreeStatus,
} from './worktree.ts';

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

export async function handleGitRequest(
  request: IncomingMessage, response: ServerResponse, url: URL,
): Promise<void> {
  const readRoutes = [
    commitGraphPath,
    worktreeStatusPath,
    fileDiffPath,
    commitDetailPath,
    commitDiffPath,
    commitFilesPath,
    commitFilePath,
    repositoryOverviewPath,
    gitCheckoutPlanPath,
  ];
  const writeRoutes = [
    gitIndexPath,
    gitIndexPathsPath,
    gitIndexAllPath,
    gitCommitPath,
    gitCheckoutDetachedPath,
  ];
  const isRead = readRoutes.includes(url.pathname);
  if (!isRead && !writeRoutes.includes(url.pathname)) {
    response.writeHead(404).end();
    return;
  }
  const method = isRead ? 'GET' : 'POST';
  if (request.method !== method) {
    response.writeHead(405, { Allow: method }).end();
    return;
  }

  let body: Record<string, unknown> = {};
  if (!isRead) {
    if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
      sendJson(response, 415, { error: 'Expected application/json.' });
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk));
    }
    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected a JSON object.');
      }
      body = parsed as Record<string, unknown>;
    } catch {
      sendJson(response, 400, { error: 'Invalid JSON request.' });
      return;
    }
  }
  const repoPath = isRead ? url.searchParams.get('repoPath') : body.repoPath;
  if (typeof repoPath !== 'string' || !repoPath) {
    sendJson(response, 400, { error: 'repoPath is required.' });
    return;
  }

  const signal = isRead ? readRequestSignal(response) : undefined;
  try {
    switch (url.pathname) {
    case gitCheckoutPlanPath: {
      const target = url.searchParams.get('target');
      if (!target || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(target)) {
        sendJson(response, 400, { error: 'A full target commit SHA is required.' });
        return;
      }
      sendJson(response, 200, await prepareCheckout(repoPath, target.toLowerCase(), signal));
      break;
    }
    case gitCheckoutDetachedPath: {
      const expected = body.expected as Record<string, unknown> | undefined;
      if (typeof body.target !== 'string'
        || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(body.target)
        || !expected || typeof expected !== 'object' || Array.isArray(expected)
        || (expected.head !== undefined && (typeof expected.head !== 'string'
          || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(expected.head)))
        || (expected.branch !== undefined
          && (typeof expected.branch !== 'string' || !expected.branch))
        || (body.backupBranch !== undefined && typeof body.backupBranch !== 'string')) {
        sendJson(response, 400, { error: 'A target commit and expected HEAD state are required.' });
        return;
      }
      sendJson(response, 200, await checkoutDetached(repoPath, {
        target: body.target.toLowerCase(),
        expected: { head: expected.head, branch: expected.branch },
        backupBranch: body.backupBranch,
      }));
      break;
    }
    case repositoryOverviewPath:
      sendJson(response, 200, await readRepositoryOverview(repoPath));
      break;
    case commitDetailPath:
    case commitDiffPath:
    case commitFilesPath:
    case commitFilePath: {
      const sha = url.searchParams.get('sha');
      if (!sha || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)) {
        sendJson(response, 400, { error: 'A full commit SHA is required.' });
        return;
      }
      if (url.pathname === commitDetailPath) {
        sendJson(response, 200, await readCommitDetail(repoPath, sha));
      } else if (url.pathname === commitFilesPath) {
        sendJson(response, 200, await readCommitFiles(repoPath, sha));
      } else {
        const path = url.searchParams.get('path');
        if (!path) {
          sendJson(response, 400, { error: 'path is required.' });
          return;
        }
        sendJson(response, 200, url.pathname === commitFilePath
          ? await readCommitFileContent(repoPath, sha, path)
          : await readCommitDiff(repoPath, sha, path));
      }
      break;
    }
    case commitGraphPath: {
      const limit = Number(url.searchParams.get('limit') ?? commitGraphLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > commitGraphLimit) {
        sendJson(response, 400, { error: `limit must be between 1 and ${commitGraphLimit}.` });
        return;
      }
      sendJson(response, 200, { commits: await readCommits(repoPath, limit) });
      break;
    }
    case worktreeStatusPath:
      sendJson(response, 200, await readWorktreeStatus(repoPath, signal));
      break;
    case fileDiffPath: {
      const path = url.searchParams.get('path');
      const staged = url.searchParams.get('staged');
      if (!path || (staged !== 'true' && staged !== 'false')) {
        sendJson(response, 400, { error: 'path and staged are required.' });
        return;
      }
      sendJson(response, 200, await readFileDiff(repoPath, path, staged === 'true', signal));
      break;
    }
    case gitIndexPath:
      if (typeof body.path !== 'string' || !body.path
        || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
        sendJson(response, 400, { error: 'path and a valid index action are required.' });
        return;
      }
      sendJson(response, 200, await changeIndex(repoPath, body.path, body.action));
      break;
    case gitIndexPathsPath:
      if (!Array.isArray(body.paths) || !body.paths.length
        || !body.paths.every((path) => typeof path === 'string' && path.length > 0)
        || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
        sendJson(response, 400, { error: 'paths and a valid index action are required.' });
        return;
      }
      sendJson(response, 200, await changeIndexPaths(repoPath, body.paths, body.action));
      break;
    case gitIndexAllPath:
      if ((body.directory !== undefined
        && (typeof body.directory !== 'string' || !body.directory))
      || (body.action !== GitIndexAction.stage && body.action !== GitIndexAction.unstage)) {
        sendJson(response, 400, { error: 'Invalid index action or directory.' });
        return;
      }
      sendJson(response, 200, await changeAllIndex(repoPath, body.action, body.directory));
      break;
    case gitCommitPath:
      if (typeof body.message !== 'string' || !body.message.trim()
        || typeof body.amend !== 'boolean') {
        sendJson(response, 400, { error: 'message and amend are required.' });
        return;
      }
      await commitWorktree(repoPath, { message: body.message, amend: body.amend });
      sendJson(response, 200, {});
      break;
    }
  } catch (error: unknown) {
    if (signal?.aborted) {
      return;
    }
    if (error instanceof GitCheckoutError) {
      sendJson(response, 409, { error: error.message, checkout: error.checkout });
      return;
    }
    if (error instanceof GitIndexLockedError || error instanceof GitSubmoduleDirtyError) {
      sendJson(response, 409, { error: error.message });
      return;
    }
    console.error('Git request failed:', error);
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}
