import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { openInVisualStudioCode } from '@glink/shell/editors';
import { getFileManagerName, openInFileManager } from '@glink/shell/file-manager';
import { z } from 'zod';
import { readJson } from './http-responses.ts';

const preferencesSchema = z.object({ visualStudioCodePath: z.string().min(1).optional() });
const openInputSchema = z.object({
  directories: z.array(z.string().min(1)).min(1),
  applicationPath: z.string().optional(),
});

export function createShellRouter(glinkHome: string) {
  const router = new Hono();
  const preferencesPath = join(glinkHome, 'shell.json');

  router.use('*', bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ error: 'Request body is too large.' }, 413),
  }));

  router.get('/', (c) => c.json({ fileManagerName: getFileManagerName() }));

  router.post('/file-manager/open', async (c) => {
    const parsed = z.object({ directory: z.string().min(1) }).safeParse(await readJson<unknown>(c));
    if (!parsed.success) {
      return c.json({ error: 'A directory path is required.' }, 400);
    }
    await openInFileManager(parsed.data.directory);
    return c.json({});
  });

  router.post('/vscode/open', async (c) => {
    const parsed = openInputSchema.safeParse(await readJson<unknown>(c));
    if (!parsed.success) {
      return c.json({ error: 'A non-empty list of directory paths is required.' }, 400);
    }
    const { directories, applicationPath: requestedPath } = parsed.data;
    const preferences = preferencesSchema.parse(await readFile(preferencesPath, 'utf8')
      .then((text) => JSON.parse(text) as unknown)
      .catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return {};
        }
        throw error;
      }));
    const applicationPath = requestedPath === undefined
      ? preferences.visualStudioCodePath
      : requestedPath.trim() || undefined;
    try {
      await openInVisualStudioCode(directories, { applicationPath });
    } catch (error) {
      console.error('Opening Visual Studio Code failed:', error);
      return c.json({
        error: error instanceof Error ? error.message : String(error),
        applicationPath,
      }, 500);
    }
    if (requestedPath !== undefined) {
      await writeFile(preferencesPath, JSON.stringify({ visualStudioCodePath: applicationPath }));
    }
    return c.json({});
  });

  return router;
}
