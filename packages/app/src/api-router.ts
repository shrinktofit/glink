import { Hono } from 'hono';
import { methodNotAllowed } from 'hono/method-not-allowed';
import { createGitRouter } from './git/git-router.ts';
import type { GitHostingService } from './git/git-hosting-service.ts';
import { RequestTasks } from './request-tasks.ts';
import { jsonError } from './http-responses.ts';

export function createRequestRouter(hosting: GitHostingService) {
  const tasks = new RequestTasks();
  const router = new Hono().basePath('/api');

  router.use('*', (_c, next) => tasks.track(next()));
  router.use(methodNotAllowed({ app: router }));
  router.onError(jsonError);

  router.get('/health', (c) => c.json({ service: 'glink' }));

  router.route('/git', createGitRouter(hosting, tasks));

  return { router, tasks };
}
