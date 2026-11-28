import { z } from 'zod';

export const gitHostingContributionPoint = 'gitHostingProviders';
export const pullRequestLinksPath = '/api/git/pull-request-links';
export const pullRequestIdSchema = z.string().regex(/^[1-9]\d*$/);
export const pullRequestLinksSchema = z.strictObject({
  links: z.record(pullRequestIdSchema, z.url({ protocol: /^https?$/ })),
});
export type PullRequestLinks = z.infer<typeof pullRequestLinksSchema>;

export const gitHostingRepositorySchema = z.custom<{
  getPullRequestUrl(id: string): string | undefined;
}>((value) => !!value && typeof value === 'object'
  && 'getPullRequestUrl' in value && typeof value.getPullRequestUrl === 'function');
export type GitHostingRepository = z.infer<typeof gitHostingRepositorySchema>;

export const gitHostingProviderSchema = z.custom<{
  matchOrigin(
    origin: string,
    context: { readonly signal: AbortSignal },
  ): Promise<GitHostingRepository | undefined>;
}>((value) => !!value && typeof value === 'object'
  && 'matchOrigin' in value && typeof value.matchOrigin === 'function');
export type GitHostingProvider = z.infer<typeof gitHostingProviderSchema>;
