import { z } from 'zod';
import { fetchJSON } from '@glink/utils/fetch-json';
import { gitHostingContributionPoint } from '@glink/extension-sdk/git';
import { parseGitOriginURL } from '@glink/utils/git-origin-url';
import type { MainExtensionContext } from '@glink/extension-sdk/main';
import type { GitHostingRequestContext, MergedPullRequest } from '@glink/extension-sdk/git';

const pullSchema = z.object({
  iid: z.number().int().positive(),
  state: z.string(),
  sha: z.string(),
  squash_commit_sha: z.string().nullable(),
  merge_commit_sha: z.string().nullable(),
  source_branch: z.string(),
  target_branch: z.string(),
});

function mergedPull(pull: z.infer<typeof pullSchema>): MergedPullRequest | undefined {
  const mergeCommit = pull.squash_commit_sha ?? pull.merge_commit_sha;
  if (pull.state !== 'merged' || !mergeCommit) {
    return undefined;
  }
  return {
    id: String(pull.iid),
    head: pull.sha,
    mergeCommit,
    sourceBranch: pull.source_branch,
    baseBranch: pull.target_branch,
  };
}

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
    let apiOrigin = webOrigin;
    let projectPath = `${groups.namespace}/${groups.repo}`;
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
          apiOrigin = base;
          projectPath = `${namespace.slice(length).join('/')}/${groups.repo}`;
          break;
        }
      }
      if (!matched) {
        return undefined;
      }
    }
    const api = `${apiOrigin}/api/v4/projects/${encodeURIComponent(decodeURIComponent(projectPath))}`;

    async function request(path: string, context: GitHostingRequestContext) {
      const credential = await context.readCredential(
        `${webOrigin}/${groups!.namespace}/${groups!.repo}.git`,
      );
      return fetchJSON(`${api}${path}`, {
        signal: context.signal,
        redirect: 'error',
        throwHttpErrors: true,
        headers: credential ? { Authorization: `Bearer ${credential.password}` } : undefined,
      });
    }

    return {
      getPullRequestUrl(id: string) {
        return `${webOrigin}/${groups.namespace}/${groups.repo}/-/merge_requests/${id}`;
      },
      async listMergedPullRequests(context: GitHostingRequestContext) {
        const pulls = z.array(pullSchema).parse(await request(
          '/merge_requests?state=merged&order_by=updated_at&sort=desc&per_page=100&page=1', context,
        ));
        return pulls.flatMap((pull) => {
          const merged = mergedPull(pull);
          return merged ? [merged] : [];
        });
      },
      async getMergedPullRequest(id: string, context: GitHostingRequestContext) {
        const merged = mergedPull(pullSchema.parse(await request(`/merge_requests/${id}`, context)));
        if (!merged) {
          return undefined;
        }
        const commits: string[] = [];
        for (let page = 1; page <= 10; page++) {
          const entries = z.array(z.object({ id: z.string() })).parse(await request(
            `/merge_requests/${id}/commits?per_page=100&page=${page}`, context,
          ));
          if (!entries.length) {
            return { ...merged, commits, complete: true };
          }
          commits.push(...entries.map((entry) => entry.id));
        }
        return { ...merged, commits, complete: false };
      },
    };
  },
};

export function activate(context: MainExtensionContext) {
  context.contributions.register(gitHostingContributionPoint, 'gitlab', provider);
}
