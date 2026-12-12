import { z } from 'zod';
export * from './commit-merge.js';
import type { GitConflict, GitConflictDiff, GitOperation } from './git-operation.ts';
export * from './git-operation.ts';

export * from './worktree-deletion.js';
export * from './git-checkout.js';
export * from './preflight.js';
export * from './branch-deletion.js';
export * from './git-push.ts';
export * from './git-history-actions.ts';
export const commitGraphPath = '/api/git/commits';
export const commitGraphLimit = 500;
export const worktreeStatusPath = '/api/git/status';
export const worktreeModificationPath = '/api/git/modification';
export const fileDiffPath = '/api/git/diff';
export const gitIndexPath = '/api/git/index';
export const gitIndexHunkPath = '/api/git/index-hunk';
export const gitIndexSelectionPath = '/api/git/index-selection';
export const gitIndexPathsPath = '/api/git/index-paths';
export const gitIndexAllPath = '/api/git/index-all';
export const gitDiscardPath = '/api/git/discard';
export const gitCommitPath = '/api/git/commit';
export const commitDetailPath = '/api/git/commit-detail';
export const commitDiffPath = '/api/git/commit-diff';
export const gitImagePath = '/api/git/image';
export const commitFilesPath = '/api/git/commit-files';
export const commitFilePath = '/api/git/commit-file';
export const repositoryOverviewPath = '/api/git/overview';
export const gitFetchPath = '/api/git/fetch';

export const gitFetchInputSchema = z.object({
  remote: z.string().min(1).optional(),
});

export type GitFetchInput = z.infer<typeof gitFetchInputSchema>;

export const gitDiscardInputSchema = z.object({
  paths: z.array(z.string().min(1)).nonempty(),
});

export type GitDiscardInput = z.infer<typeof gitDiscardInputSchema>;

export interface GitReference {
  name: string;
  sha: string;
  current: boolean;
}

export enum GitRevisionKind {
  branch = 'branch',
  tag = 'tag',
  commit = 'commit',
}

export interface GitRevision {
  kind: GitRevisionKind;
  revision: string;
}

/** A selectable named reference, always peeled to a commit object. */
export interface GitReferenceOption {
  ref: string;
  name: string;
  kind: GitRevisionKind.branch | GitRevisionKind.tag;
  commit: string;
  current: boolean;
}

export interface GitWorktree {
  path: string;
  head?: string;
  branch?: string;
  current: boolean;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface GitRemote {
  name: string;
  fetchUrl: string;
  branches: GitReference[];
}

export interface GitStash {
  name: string;
  sha: string;
  subject: string;
}

export interface GitSubmodule {
  path: string;
  sha: string;
  initialized: boolean;
}

export interface RepositoryOverview {
  rootPath: string;
  worktrees: GitWorktree[];
  branches: GitReference[];
  remotes: GitRemote[];
  tags: GitReference[];
  stashes: GitStash[];
  submodules: GitSubmodule[];
}

export enum GitDiffType {
  added = 'A',
  deleted = 'D',
  modified = 'M',
  renamed = 'R',
  copied = 'C',
  unmerged = 'U',
  typeChanged = 'T',
  untracked = '?',
}

export enum GitIndexAction {
  stage = 'stage',
  unstage = 'unstage',
}

export interface GitFileChange {
  path: string;
  originalPath?: string;
  type: GitDiffType;
  stageBlockedReason?: string;
  conflict?: GitConflict;
}

export interface ChangesSnapshot {
  unstaged: GitFileChange[];
  staged: GitFileChange[];
  head?: string;
  branch?: string;
  indexFingerprint: string;
  /**
   * Full project reads include these paths, as do edits that may change index membership.
   * Workspace responses exclude submodules reached through directory links.
   */
  submodulePaths?: string[];
  commitBlockedReason?: string;
  amendBlockedReason?: string;
  operation?: GitOperation;
}

export interface WorktreeStatus extends ChangesSnapshot {
  headMessage?: string;
}

export interface WorktreeModificationStatus {
  modified: boolean;
}

export interface FileDiffResponse {
  original: string;
  modified: string;
  indexPatch?: GitIndexPatch;
  conflict?: GitConflictDiff;
  image?: GitImageDiff;
}

export enum GitImageMediaType {
  png = 'image/png',
  jpeg = 'image/jpeg',
  webp = 'image/webp',
  gif = 'image/gif',
  svg = 'image/svg+xml',
}

export interface GitImageResource {
  url: string;
  mediaType: GitImageMediaType;
  byteLength: number;
}

export interface GitImageDiff {
  original?: GitImageResource;
  modified?: GitImageResource;
}

export interface GitOperationResult {
  status: WorktreeStatus;
  error?: string;
}

export type GitOperationEvent
  = | { progress: string }
    | { edit: { id: string; message: string } }
    | { result: GitOperationResult }
    | { error: string };

export interface GitDiffHunk {
  originalStart: number;
  originalLines: number;
  modifiedStart: number;
  modifiedLines: number;
}

export interface GitIndexPatch {
  fingerprint: string;
  hunks: GitDiffHunk[];
  changes: GitDiffHunk[];
}

export const gitIndexHunkInputSchema = z.object({
  path: z.string().min(1),
  action: z.enum(GitIndexAction),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  hunkIndex: z.number().int().nonnegative(),
});

export type GitIndexHunkInput = z.infer<typeof gitIndexHunkInputSchema>;

const gitLineRangeSchema = z.object({
  startLineNumber: z.number().int().positive(),
  endLineNumber: z.number().int().positive(),
}).refine((range) => range.endLineNumber >= range.startLineNumber);

export type GitLineRange = z.infer<typeof gitLineRangeSchema>;

export const gitIndexSelectionInputSchema = z.object({
  path: z.string().min(1),
  action: z.enum(GitIndexAction),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  ranges: z.array(gitLineRangeSchema).nonempty(),
});

export type GitIndexSelectionInput = z.infer<typeof gitIndexSelectionInputSchema>;

export const gitCommitInputSchema = z.union([
  z.object({
    message: z.string().refine((message) => !!message.trim()),
    amend: z.boolean().optional(),
    noEdit: z.literal(false).optional(),
  }),
  z.object({
    amend: z.literal(true),
    noEdit: z.literal(true),
  }),
]);

export type GitCommitInput = z.infer<typeof gitCommitInputSchema>;

export interface GitCommit {
  sha: string;
  parents: string[];
  subject: string;
  author: string;
  authoredAt: string;
}

export interface CommitGraphResponse {
  commits: GitCommit[];
}

export interface GitCommitDetail extends GitCommit {
  baseSha?: string;
  message: string;
  authorEmail: string;
  files: GitFileChange[];
}

export interface GitCommitTreeEntry {
  path: string;
  sha: string;
  mode: string;
}

export interface GitCommitFilesResponse {
  files: GitCommitTreeEntry[];
}

export interface GitCommitFileResponse {
  content: string;
  binary: boolean;
}
