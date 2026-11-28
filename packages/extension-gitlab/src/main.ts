import { z } from 'zod';
import { fetchJSON } from '@glink/utils/fetch-json';
import { gitHostingContributionPoint } from '@glink/extension-sdk/git';
import { parseGitOriginURL } from '@glink/utils/git-origin-url';
import type { MainExtensionContext } from '@glink/extension-sdk/main';

const metadataSchema = z.object({
  version: z.string().min(1),
  revision: z.string(),
  enterprise: z.boolean(),
});

export const provider = {
  async matchOrigin(origin: string, { signal }: { signal: AbortSignal }) {
    const parsed = parseGitOriginURL(origin);
    if (!parsed || ![
      'http:',
      'https:',
      'ssh:',
      'git:',
    ].includes(parsed.url.protocol)) {
      return undefined;
    }
    const { url } = parsed;
    const groups = /^\/(?<namespace>[^/]+(?:\/[^/]+)*)\/(?<repo>[^/]+?)(?:\.git)?\/?$/.exec(url.pathname)?.groups;
    if (!groups) {
      return undefined;
    }
    const webOrigin = ['http:', 'https:'].includes(url.protocol)
      ? url.origin
      : new URL(`https://${url.hostname}`).origin;
    if (url.hostname.toLowerCase() !== 'gitlab.com') {
      let matched = false;
      const namespace = groups.namespace.split('/');
      // Earlier namespace segments may be a self-managed deployment's URL prefix.
      for (let length = 0; length < namespace.length; length++) {
        const prefix = namespace.slice(0, length).join('/');
        const base = prefix ? `${webOrigin}/${prefix}` : webOrigin;
        let metadata: unknown;
        try {
          metadata = await fetchJSON(`${base}/api/v4/metadata`, { signal });
        } catch (error) {
          if (error instanceof SyntaxError) {
            continue;
          }
          throw error;
        }
        if (metadataSchema.safeParse(metadata).success) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        return undefined;
      }
    }
    return {
      getPullRequestUrl(id: string) {
        return `${webOrigin}/${groups.namespace}/${groups.repo}/-/merge_requests/${id}`;
      },
    };
  },
};

export function activate(context: MainExtensionContext) {
  context.contributions.register(gitHostingContributionPoint, 'gitlab', provider);
}
