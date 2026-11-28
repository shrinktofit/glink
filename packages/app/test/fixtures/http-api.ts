import { getRequestListener } from '@hono/node-server';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ContributionPointService } from '@glink/contribution-point-service';
import type { ExtensionContributionSource } from '@glink/protocol/extension-main';
import { GitHostingService } from '../../src/git/git-hosting-service.ts';
import { createRequestRouter } from '../../src/api-router.ts';
import { createGlinkRouter } from '../../src/workspace/workspace-router.ts';

export function createTestGitHostingService() {
  const contributions = new ContributionPointService<ExtensionContributionSource>((error) => {
    throw error;
  });
  return new GitHostingService(contributions);
}

export function createTestGitRequestHandler(hosting: GitHostingService) {
  const { router } = createRequestRouter(hosting);
  const listener = getRequestListener(router.fetch, { overrideGlobalObjects: false });
  return (request: IncomingMessage, response: ServerResponse) => {
    void listener(request, response);
  };
}

export async function createTestWorkspaceRequestHandler(options: {
  glinkHome: string;
  gitHosting: GitHostingService;
}) {
  const { router } = await createGlinkRouter(options);
  const listener = getRequestListener(router.fetch, { overrideGlobalObjects: false });
  return (request: IncomingMessage, response: ServerResponse) => {
    void listener(request, response);
  };
}
