import { z } from 'zod';
import type { GitCheckoutState, GitCheckoutResult } from './git-checkout.ts';
import type { PreflightState } from './preflight.ts';

const commitShaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
export const gitCheckoutBranchPath = '/api/git/checkout-branch';
export const gitCreateBranchPath = '/api/git/create-branch';
export const gitReplayPath = '/api/git/replay';
export const gitResetPath = '/api/git/reset';
export const gitSquashPath = '/api/git/squash';
export const gitCheckoutStateSchema = z.object({
  head: commitShaSchema.optional(),
  branch: z.string().min(1).optional(),
});

export const gitCheckoutBranchInputSchema = z.object({
  branch: z.string().min(1),
  target: commitShaSchema,
  expected: gitCheckoutStateSchema,
  backupBranch: z.string().optional(),
});
export type GitCheckoutBranchInput = z.infer<typeof gitCheckoutBranchInputSchema>;

export const gitCreateBranchInputSchema = z.object({
  name: z.string().min(1),
  target: commitShaSchema,
  checkout: z.boolean(),
  expected: gitCheckoutStateSchema.optional(),
  backupBranch: z.string().optional(),
});
export type GitCreateBranchInput = z.infer<typeof gitCreateBranchInputSchema>;
export interface GitCreateBranchResult {
  name: string;
  checkout?: GitCheckoutResult;
}

export enum GitReplayOperation {
  cherryPick = 'cherry-pick',
  revert = 'revert',
}

export const gitReplayTargetSchema = z.object({
  operation: z.enum(GitReplayOperation),
  commits: z.array(z.object({
    sha: commitShaSchema,
    mainline: z.number().int().positive().optional(),
  })).min(1).max(500),
  commit: z.boolean(),
});
export type GitReplayTarget = z.infer<typeof gitReplayTargetSchema>;

export const gitReplayInputSchema = gitReplayTargetSchema.extend({
  expected: gitCheckoutStateSchema,
  fingerprint: z.string().min(1),
});
export type GitReplayInput = z.infer<typeof gitReplayInputSchema>;

export interface GitReplayStep {
  sha: string;
  subject: string;
  state: PreflightState;
  conflicts?: string[];
  error?: string;
  empty?: boolean;
}
export interface GitReplayPlan {
  current: GitCheckoutState;
  fingerprint: string;
  steps: GitReplayStep[];
  error?: string;
  canExecute: boolean;
}
export interface GitReplayResult {
  head: string;
  committed: boolean;
}
export type GitReplayEvent = {
  progress: { sha: string; completed: boolean };
} | { result: GitReplayResult } | { error: string };

export enum GitResetMode {
  soft = 'soft',
  mixed = 'mixed',
  hard = 'hard',
}
export const gitResetTargetSchema = z.object({
  target: commitShaSchema,
  mode: z.enum(GitResetMode),
});
export type GitResetTarget = z.infer<typeof gitResetTargetSchema>;
export const gitResetInputSchema = gitResetTargetSchema.extend({
  expected: gitCheckoutStateSchema,
  fingerprint: z.string().min(1),
});
export type GitResetInput = z.infer<typeof gitResetInputSchema>;
export interface GitResetPlan {
  current: GitCheckoutState;
  fingerprint: string;
  staged: number;
  unstaged: number;
}

export const gitSquashTargetSchema = z.object({
  commits: z.array(commitShaSchema).min(2).max(500),
});
export type GitSquashTarget = z.infer<typeof gitSquashTargetSchema>;

export const gitSquashInputSchema = gitSquashTargetSchema.extend({
  message: z.string().trim().min(1).refine((message) => !message.includes('\0')),
  expected: gitCheckoutStateSchema,
  fingerprint: z.string().min(1),
});
export type GitSquashInput = z.infer<typeof gitSquashInputSchema>;

export interface GitSquashPlan {
  current: GitCheckoutState;
  fingerprint: string;
  commits: Array<{ sha: string; subject: string; message: string }>;
  following: number;
  message: string;
}
