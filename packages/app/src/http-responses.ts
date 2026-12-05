import { HTTPException } from 'hono/http-exception';
import { stream } from 'hono/streaming';
import type { Context, ErrorHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { RequestTasks } from './request-tasks.ts';
import { WorkspaceError } from './workspace/workspace-error.ts';
import { ProjectDisableConfirmationError } from './workspace/project-disable-confirmation-error.ts';
import { WorktreeRemovalError } from './git/worktree-removal.ts';
import { GitCheckoutError } from './git/checkout.ts';
import { GitIndexLockedError } from './git/git-index-locked-error.ts';
import { GitSubmoduleDirtyError } from './git/git-submodule-dirty-error.ts';
import { GitDiffChangedError } from './git/git-diff-changed-error.ts';
import { CommitMergeChangedError } from './git/commit-merge-service.ts';

export async function readJson<T>(c: Context): Promise<T> {
  try {
    return await c.req.json<T>();
  } catch {
    throw new HTTPException(400, { message: 'Invalid JSON request.' });
  }
}

export const jsonError: ErrorHandler = (error, c) => {
  let status = 500;
  if (error instanceof HTTPException || error instanceof WorkspaceError
    || error instanceof WorktreeRemovalError) {
    status = error.status;
  } else if (error instanceof GitCheckoutError || error instanceof GitIndexLockedError
    || error instanceof GitSubmoduleDirtyError || error instanceof GitDiffChangedError
    || error instanceof CommitMergeChangedError) {
    status = 409;
  }
  if (status >= 500 && !c.req.raw.signal.aborted) {
    console.error('API request failed:', error);
  }
  return c.json({
    error: error.message,
    ...(error instanceof ProjectDisableConfirmationError
      ? { disableConfirmation: error.confirmation }
      : {}),
    ...(error instanceof GitCheckoutError ? { checkout: error.checkout } : {}),
  }, status as ContentfulStatusCode);
};

export function streamJson<T>(
  c: Context,
  tasks: RequestTasks,
  action: (send: (event: T) => void, signal: AbortSignal) => Promise<void>,
) {
  c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
  c.header('Cache-Control', 'no-cache, no-transform');
  c.header('X-Accel-Buffering', 'no');
  return stream(c, (writer) => tasks.track((async () => {
    const controller = new AbortController();
    writer.onAbort(() => controller.abort());
    const signal = AbortSignal.any([c.req.raw.signal, controller.signal]);
    let pending = Promise.resolve();
    const send = (event: T | { error: string }) => {
      if (!writer.aborted) {
        pending = pending.then(async () => {
          await writer.writeln(JSON.stringify(event));
        });
      }
    };
    try {
      await action(send, signal);
    } catch (error) {
      if (!signal.aborted) {
        send({ error: error instanceof Error ? error.message : String(error) });
      }
    }
    await pending;
  })()));
}
