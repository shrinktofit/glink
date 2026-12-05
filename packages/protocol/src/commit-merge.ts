import { z } from 'zod';

export enum CommitMergeStatus {
  confirmed = 'confirmed',
  partial = 'partial',
  unconfirmed = 'unconfirmed',
}

export enum CommitMergeReason {
  unsupported = 'unsupported',
  noMatch = 'noMatch',
  incomplete = 'incomplete',
  notRetained = 'notRetained',
  additionalCommits = 'additionalCommits',
  requestFailed = 'requestFailed',
}

export const commitMergeResultSchema = z.strictObject({
  status: z.enum(CommitMergeStatus),
  head: z.string(),
  total: z.number().int().nonnegative(),
  uncovered: z.number().int().nonnegative(),
  pullRequests: z.array(z.strictObject({
    id: z.string(),
    url: z.url({ protocol: /^https?$/ }),
    mergeCommit: z.string(),
    baseBranch: z.string(),
    retainingRefs: z.array(z.string()),
  })),
  containingRefs: z.array(z.string()).optional(),
  baseline: z.strictObject({
    ref: z.string().optional(),
    commit: z.string().optional(),
    merged: z.boolean(),
  }).optional(),
  reason: z.enum(CommitMergeReason).optional(),
  detail: z.string().optional(),
});
export type CommitMergeResult = z.infer<typeof commitMergeResultSchema>;
export type CommitMergeEvent = { result: CommitMergeResult } | { error: string };

export const commitMergeInputSchema = z.strictObject({
  token: z.string().min(1),
  pullRequest: z.string().trim().min(1).optional(),
  refresh: z.boolean().optional(),
});
