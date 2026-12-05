import { z } from 'zod';
import { Buffer } from 'node:buffer';
import { fetchJSON } from '@glink/utils/fetch-json';
import { gitHostingContributionPoint } from '@glink/extension-sdk/git';
import { parseGitOriginURL } from '@glink/utils/git-origin-url';
import type { MainExtensionContext } from '@glink/extension-sdk/main';
import type { GitHostingRequestContext, MergedPullRequest } from '@glink/extension-sdk/git';

const pullSchema = z.object({
  number: z.number().int().positive(),
  merged: z.boolean(),
  merge_commit_sha: z.string().nullable(),
  head: z.object({ sha: z.string(), ref: z.string() }),
  base: z.object({ ref: z.string() }),
});

function mergedPull(pull: z.infer<typeof pullSchema>): MergedPullRequest | undefined {
  if (!pull.merged || !pull.merge_commit_sha) {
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

const versionSchema = z.object({ version: z.string().min(1) });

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
    const groups = /^\/(?<prefix>(?:[^/]+\/)*)(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/.exec(url.pathname)?.groups;
    if (!groups) {
      return undefined;
    }
    const webOrigin = ['http:', 'https:'].includes(url.protocol)
      ? url.origin
      : new URL(`https://${url.hostname}`).origin;
    let metadata: unknown;
    try {
      metadata = await fetchJSON(`${webOrigin}/${groups.prefix}api/v1/version`, { signal });
    } catch (error) {
      if (error instanceof SyntaxError) {
        return undefined;
      }
      throw error;
    }
    if (!versionSchema.safeParse(metadata).success) {
      return undefined;
    }
    const api = `${webOrigin}/${groups.prefix}api/v1/repos/${groups.owner}/${groups.repo}`;

    async function request(path: string, context: GitHostingRequestContext) {
      const credential = await context.readCredential(
        `${webOrigin}/${groups!.prefix}${groups!.owner}/${groups!.repo}.git`,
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
        return `${webOrigin}/${groups.prefix}${groups.owner}/${groups.repo}/pulls/${id}`;
      },
      async listMergedPullRequests(context: GitHostingRequestContext) {
        const pulls = z.array(pullSchema).parse(await request(
          '/pulls?state=closed&sort=recentclose&limit=100&page=1', context,
        ));
        return pulls.flatMap((pull) => {
          const merged = mergedPull(pull);
          return merged ? [merged] : [];
        });
      },
      async getMergedPullRequest(id: string, context: GitHostingRequestContext) {
        const merged = mergedPull(pullSchema.parse(await request(`/pulls/${id}`, context)));
        if (!merged) {
          return undefined;
        }
        const commits: string[] = [];
        for (let page = 1; page <= 10; page++) {
          const entries = z.array(z.object({ sha: z.string() })).parse(await request(
            `/pulls/${id}/commits?limit=100&page=${page}&files=false&verification=false`, context,
          ));
          if (!entries.length) {
            return { ...merged, commits, complete: true };
          }
          commits.push(...entries.map((entry) => entry.sha));
        }
        return { ...merged, commits, complete: false };
      },
    };
  },
};

export function activate(context: MainExtensionContext) {
  context.contributions.register(gitHostingContributionPoint, 'gitea', provider);
}
