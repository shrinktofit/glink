import { z } from 'zod';

export const gitHostingContributionPoint = 'gitHostingProviders';
export const pullRequestLinksPath = '/api/git/pull-request-links';
export const pullRequestIdSchema = z.string().regex(/^[1-9]\d*$/);
export const pullRequestLinksSchema = z.strictObject({
  links: z.record(pullRequestIdSchema, z.url({ protocol: /^https?$/ })),
});
export type PullRequestLinks = z.infer<typeof pullRequestLinksSchema>;

const commitShaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
export const mergedPullRequestSchema = z.strictObject({
  id: pullRequestIdSchema,
  head: commitShaSchema,
  mergeCommit: commitShaSchema,
  sourceBranch: z.string(),
  baseBranch: z.string().min(1),
});
export type MergedPullRequest = z.infer<typeof mergedPullRequestSchema>;

export const mergedPullRequestDetailsSchema = mergedPullRequestSchema.extend({
  commits: z.array(commitShaSchema),
  complete: z.boolean(),
});
export type MergedPullRequestDetails = z.infer<typeof mergedPullRequestDetailsSchema>;

export interface GitHostingRequestContext {
  readonly signal: AbortSignal;
  readCredential(url: string): Promise<{ username: string; password: string } | undefined>;
}

export const gitHostingRepositorySchema = z.custom<{
  getPullRequestUrl(id: string): string | undefined;
  listMergedPullRequests?(context: GitHostingRequestContext): Promise<MergedPullRequest[]>;
  getMergedPullRequest?(
    id: string, context: GitHostingRequestContext,
  ): Promise<MergedPullRequestDetails | undefined>;
}>((value) => !!value && typeof value === 'object'
  && 'getPullRequestUrl' in value && typeof value.getPullRequestUrl === 'function'
  && (!('listMergedPullRequests' in value) || value.listMergedPullRequests === undefined
    || typeof value.listMergedPullRequests === 'function')
  && (!('getMergedPullRequest' in value) || value.getMergedPullRequest === undefined
    || typeof value.getMergedPullRequest === 'function'));
export type GitHostingRepository = z.infer<typeof gitHostingRepositorySchema>;

export const gitHostingProviderSchema = z.custom<{
  matchOrigin(
    origin: string,
    context: { readonly signal: AbortSignal },
  ): Promise<GitHostingRepository | undefined>;
}>((value) => !!value && typeof value === 'object'
  && 'matchOrigin' in value && typeof value.matchOrigin === 'function');
export type GitHostingProvider = z.infer<typeof gitHostingProviderSchema>;
