import { z } from 'zod';

export const gitPushOptionsPath = '/api/git/push-options';
export const gitPushPreviewPath = '/api/git/push-preview';
export const gitPushPath = '/api/git/push';

export const gitPushTargetSchema = z.object({
  branch: z.string().min(1),
  remote: z.string().min(1),
  remoteBranch: z.string().min(1),
});

export type GitPushTarget = z.infer<typeof gitPushTargetSchema>;

export const gitPushInputSchema = gitPushTargetSchema.extend({
  expectedCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
  setUpstream: z.boolean(),
});

export type GitPushInput = z.infer<typeof gitPushInputSchema>;

export interface GitPushOptions {
  remotes: Array<{ name: string; pushUrls: string[] }>;
  defaultRemote?: string;
  defaultBranch: string;
  upstream?: { remote: string; branch: string };
}

export enum GitPushUpdateKind {
  create = 'create',
  fastForward = 'fastForward',
  upToDate = 'upToDate',
}

export interface GitPushUpdate {
  url: string;
  kind: GitPushUpdateKind;
  commits?: number;
}

export interface GitPushResult {
  commit: string;
  updates: GitPushUpdate[];
}

export type GitPushEvent = { progress: string } | { result: GitPushResult } | { error: string };
