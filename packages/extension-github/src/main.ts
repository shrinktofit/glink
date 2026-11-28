import { z } from 'zod';
import { fetchJSON } from '@glink/utils/fetch-json';
import { gitHostingContributionPoint } from '@glink/extension-sdk/git';
import { parseGitOriginURL } from '@glink/utils/git-origin-url';
import type { MainExtensionContext } from '@glink/extension-sdk/main';

const enterpriseMetadataSchema = z.object({
  installed_version: z.string().min(1),
  verifiable_password_authentication: z.boolean(),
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
    const groups = /^\/(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/.exec(url.pathname)?.groups;
    if (!groups) {
      return undefined;
    }
    const webOrigin = ['http:', 'https:'].includes(url.protocol)
      ? url.origin
      : new URL(`https://${url.hostname}`).origin;
    if (url.hostname.toLowerCase() !== 'github.com') {
      let metadata: unknown;
      try {
        metadata = await fetchJSON(`${webOrigin}/api/v3/meta`, { signal });
      } catch (error) {
        if (error instanceof SyntaxError) {
          return undefined;
        }
        throw error;
      }
      if (!enterpriseMetadataSchema.safeParse(metadata).success) {
        return undefined;
      }
    }
    return {
      getPullRequestUrl(id: string) {
        return `${webOrigin}/${groups.owner}/${groups.repo}/pull/${id}`;
      },
    };
  },
};

export function activate(context: MainExtensionContext) {
  context.contributions.register(gitHostingContributionPoint, 'github', provider);
}
