import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Hono } from 'hono';
import { etag } from 'hono/etag';
import { methodNotAllowed } from 'hono/method-not-allowed';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context } from 'hono';

export function createFrontendRouter(webRoot: string, cacheFrontendFiles: boolean) {
  const router = new Hono();

  router.use(methodNotAllowed({ app: router }));

  router.use('*', async (c, next) => {
    await next();
    if (!cacheFrontendFiles || !c.req.path.startsWith('/assets/')) {
      c.header('Cache-Control', 'no-cache');
    }
  });

  router.use('*', etag());

  const options = {
    root: webRoot,
    onFound: async (path: string, c: Context) => {
      const info = await stat(path);
      c.header('ETag', `W/"${info.size}-${info.mtimeMs}"`);
    },
  };
  const index = serveStatic({ ...options, path: 'index.html' });

  router.get('/__glink_storage', (c) => c.html('<!doctype html><title>Glink</title>'));

  router.on('GET', ['/workspace', '/workspace/*', '/worktree/*'], index);

  router.get('*', serveStatic(options));

  router.get('*', async (c, next) => {
    if (c.req.path.startsWith('/assets/') || extname(c.req.path)) {
      return c.notFound();
    }
    return await index(c, next) ?? c.notFound();
  });

  return router;
}
