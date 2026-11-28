import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import type { Server } from 'node:http';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { Hono } from 'hono';
import { createAdaptorServer } from '@hono/node-server';
import { createGlinkRouter } from './workspace/workspace-router.ts';
import { createFrontendRouter } from './frontend-router.ts';
import { ContributionPointService } from '@glink/contribution-point-service';
import type { ExtensionContributionSource } from '@glink/protocol/extension-main';
import { ExtensionHost } from './extensions/extension-host.ts';
import { GitHostingService } from './git/git-hosting-service.ts';
import type { RequestTasks } from './request-tasks.ts';

export interface GlinkServerOptions {
  glinkHome: string;
  glinkVersion: string;
  webRoot: string;
  cacheFrontendFiles: boolean;
  host: string;
  port: number;
  extensionDirectories?: readonly string[];
}

export class GlinkServer {
  static async start(options: GlinkServerOptions) {
    if (!(await stat(join(options.webRoot, 'index.html'))).isFile()) {
      throw new Error('Glink frontend index.html is not a file.');
    }
    const contributions = new ContributionPointService<ExtensionContributionSource>(
      (error) => console.error('Contribution delivery failed:', error),
    );
    const hosting = new GitHostingService(contributions);
    const api = await createGlinkRouter({
      glinkHome: options.glinkHome,
      gitHosting: hosting,
    });
    const extensions = await ExtensionHost.open(options.extensionDirectories ?? [], contributions, {
      glinkVersion: options.glinkVersion,
    });

    api.router.all('/', (c) => c.notFound());

    api.router.all('*', (c) => c.notFound());

    const router = new Hono();

    router.route('/', api.router);

    router.route('/', createFrontendRouter(options.webRoot, options.cacheFrontendFiles));

    const server = createAdaptorServer({
      fetch: router.fetch,
      overrideGlobalObjects: false,
    }) as Server;
    const listening = once(server, 'listening');
    server.listen(options.port, options.host);
    try {
      await listening;
    } catch (cause) {
      try {
        extensions.close();
      } finally {
        hosting.close();
      }
      throw cause;
    }
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Glink requires a TCP server address.');
    }
    const localHost = options.host === '0.0.0.0'
      ? '127.0.0.1'
      : options.host === '::' ? '::1' : options.host;
    const hostname = isIP(localHost) === 6 ? `[${localHost}]` : localHost;
    return new GlinkServer(
      server,
      `http://${hostname}:${address.port}/`,
      router,
      api.tasks,
      extensions,
      hosting,
    );
  }

  readonly url: string;

  async fetch(request: Request): Promise<Response> {
    if (this._closing) {
      return Response.json({ error: 'Glink is shutting down.' }, { status: 503 });
    }
    return this._router.fetch(request);
  }

  close(): Promise<void> {
    this._closing ??= this._stop();
    return this._closing;
  }

  private constructor(
    server: Server,
    url: string,
    router: Hono,
    tasks: RequestTasks,
    extensions: ExtensionHost,
    hosting: GitHostingService,
  ) {
    this._server = server;
    this.url = url;
    this._router = router;
    this._tasks = tasks;
    this._extensions = extensions;
    this._hosting = hosting;
  }

  private readonly _server: Server;
  private readonly _router: Hono;
  private readonly _tasks: RequestTasks;
  private readonly _extensions: ExtensionHost;
  private readonly _hosting: GitHostingService;
  private _closing?: Promise<void>;

  private async _stop() {
    await new Promise<void>((fulfill, reject) => {
      this._server.close((error) => error ? reject(error) : fulfill());
    });
    await this._tasks.settle();
    try {
      this._extensions.close();
    } finally {
      this._hosting.close();
    }
  }
}
