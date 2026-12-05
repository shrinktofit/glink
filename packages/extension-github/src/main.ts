import { z } from 'zod';
import { Buffer } from 'node:buffer';
import { fetchJSON } from '@glink/utils/fetch-json';
import { gitHostingContributionPoint } from '@glink/extension-sdk/git';
import { parseGitOriginURL } from '@glink/utils/git-origin-url';
import type { MainExtensionContext } from '@glink/extension-sdk/main';
import type { GitHostingRequestContext, MergedPullRequest } from '@glink/extension-sdk/git';

const pullSchema = z.object({
  number: z.number().int().positive(),
  merged_at: z.string().nullable().optional(),
  merged: z.boolean().optional(),
  merge_commit_sha: z.string().nullable(),
  head: z.object({ sha: z.string(), ref: z.string() }),
  base: z.object({ ref: z.string() }),
});

function mergedPull(pull: z.infer<typeof pullSchema>): MergedPullRequest | undefined {
  if ((!pull.merged && !pull.merged_at) || !pull.merge_commit_sha) {
    return undefined;
  }
  return {
    id: String(pull.number),
    head: pull.head.sha,
    mergeCommit: pull.merge_commit_sha,
    sourceBranch: pull.head.ref,
    baseBranch: pull.base.ref,
  };
}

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
    const api = `${url.hostname.toLowerCase() === 'github.com'
      ? 'https://api.github.com'
      : `${webOrigin}/api/v3`}/repos/${groups.owner}/${groups.repo}`;

    async function request(path: string, context: GitHostingRequestContext) {
      const credential = await context.readCredential(
        `${webOrigin}/${groups!.owner}/${groups!.repo}.git`,
      );
      return fetchJSON(`${api}${path}`, {
        signal: context.signal,
        redirect: 'error',
        throwHttpErrors: true,
        headers: credential
          ? {
            Authorization: `Basic ${Buffer.from(`${credential.username}:${credential.password}`)
              .toString('base64')}`,
          }
          : undefined,
      });
    }

    return {
      getPullRequestUrl(id: string) {
        return `${webOrigin}/${groups.owner}/${groups.repo}/pull/${id}`;
      },
      async listMergedPullRequests(context: GitHostingRequestContext) {
        const pulls = z.array(pullSchema).parse(await request(
          '/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1', context,
        ));
        return pulls.flatMap((pull) => {
          const merged = mergedPull(pull);
          return merged ? [merged] : [];
        });
      },
      async getMergedPullRequest(id: string, context: GitHostingRequestContext) {
        const pull = pullSchema.extend({ commits: z.number().int().nonnegative() })
          .parse(await request(`/pulls/${id}`, context));
        const merged = mergedPull(pull);
        if (!merged) {
          return undefined;
        }
        const commits: string[] = [];
        for (let page = 1; page <= 3 && commits.length < Math.min(pull.commits, 250); page++) {
          const entries = z.array(z.object({ sha: z.string() })).parse(await request(
            `/pulls/${id}/commits?per_page=100&page=${page}`, context,
          ));
          commits.push(...entries.map((entry) => entry.sha));
          if (!entries.length) {
            break;
          }
        }
        return { ...merged, commits, complete: commits.length === pull.commits };
      },
    };
  },
};

export function activate(context: MainExtensionContext) {
  context.contributions.register(gitHostingContributionPoint, 'github', provider);
}
