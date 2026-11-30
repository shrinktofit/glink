import { z } from 'zod';
import { diffSelectionSchema } from '../diff/diff-selection.js';

export enum ReviewScopeKind {
  workspace = 'workspace',
  worktree = 'worktree',
}

export enum ReviewComparison {
  unstaged = 'unstaged',
  staged = 'staged',
  commit = 'commit',
}

export const reviewComparisonLabels: Record<ReviewComparison, string> = {
  unstaged: '未暂存',
  staged: '已暂存',
  commit: '提交',
};

const scopeSchema = z.object({
  kind: z.enum(ReviewScopeKind),
  id: z.string(),
  name: z.string(),
});
export type ReviewScope = z.infer<typeof scopeSchema>;

const sourceSchema = z.object({
  worktreePath: z.string(),
  projectId: z.string().optional(),
  projectName: z.string(),
  path: z.string(),
  comparison: z.enum(ReviewComparison),
  commit: z.string().optional(),
  baseCommit: z.string().optional(),
  head: z.string().optional(),
});
export type ReviewSource = z.infer<typeof sourceSchema>;

export const reviewQuoteSchema = z.object({ source: sourceSchema, selection: diffSelectionSchema });
export type ReviewQuote = z.infer<typeof reviewQuoteSchema>;

const commentSchema = z.object({
  id: z.string(),
  body: z.string(),
  quote: reviewQuoteSchema,
  createdAt: z.string(),
});
export type ReviewComment = z.infer<typeof commentSchema>;

const batchSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  scope: scopeSchema,
  target: z.object({ connectionId: z.string(), threadId: z.string() }),
  summary: z.string(),
  comments: z.array(commentSchema),
  message: z.string(),
});
export type ReviewBatch = z.infer<typeof batchSchema>;

export const reviewDraftSchema = z.object({
  scope: scopeSchema,
  summary: z.string(),
  targetThreadId: z.string(),
  comments: z.array(commentSchema),
  composer: z.object({
    quote: reviewQuoteSchema,
    body: z.string(),
    commentId: z.string().optional(),
  }).optional(),
  lastBatch: batchSchema.optional(),
});
export type ReviewDraft = z.infer<typeof reviewDraftSchema>;

export function reviewScopeKey(scope: ReviewScope) {
  const id = scope.kind === ReviewScopeKind.worktree
    ? scope.id.replaceAll('\\', '/').replace(/\/$/, '')
    : scope.id;
  return `${scope.kind}:${/^[a-z]:\//i.test(id) ? id.toLowerCase() : id}`;
}

export function sameReviewSource(a: ReviewSource, b: ReviewSource) {
  return a.worktreePath.replaceAll('\\', '/') === b.worktreePath.replaceAll('\\', '/')
    && a.path === b.path && a.comparison === b.comparison && a.commit === b.commit
    && a.baseCommit === b.baseCommit;
}
