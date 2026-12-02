import { z } from 'zod';

export const gitConflictPath = '/api/git/conflict';
export const gitOperationPath = '/api/git/operation';
export const gitOperationMessagePath = '/api/git/operation-message';

export enum GitOperationKind {
  rebase = 'rebase',
  merge = 'merge',
  cherryPick = 'cherry-pick',
  revert = 'revert',
  am = 'am',
}

export enum GitOperationPause {
  conflicts = 'conflicts',
  edit = 'edit',
  paused = 'paused',
  ready = 'ready',
}

export enum GitOperationAction {
  continue = 'continue',
  skip = 'skip',
  abort = 'abort',
}

export interface GitOperation {
  kind: GitOperationKind;
  pause: GitOperationPause;
  fingerprint: string;
  branch?: string;
  onto?: string;
  commit?: string;
  completed?: number;
  total?: number;
  canContinue: boolean;
  continueBlockedReason?: string;
}

export enum GitConflictCode {
  bothDeleted = 'DD',
  addedByUs = 'AU',
  deletedByThem = 'UD',
  addedByThem = 'UA',
  deletedByUs = 'DU',
  bothAdded = 'AA',
  bothModified = 'UU',
}

export interface GitConflictVersion {
  oid: string;
  mode: string;
}

export interface GitConflict {
  code: GitConflictCode;
  base?: GitConflictVersion;
  current?: GitConflictVersion;
  incoming?: GitConflictVersion;
}

export interface GitConflictDiff {
  fingerprint: string;
  base: string;
  current: string;
  incoming: string;
  result: string;
  text: boolean;
  unmodifiedMergeResult: boolean;
  reason?: string;
  currentRevision?: { sha: string; subject: string };
  incomingRevision?: { sha: string; subject: string };
  versions: GitConflict;
}

export enum GitConflictChoice {
  current = 'current',
  incoming = 'incoming',
  delete = 'delete',
}

export const gitConflictSaveSchema = z.object({
  path: z.string().min(1),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  stage: z.boolean(),
  content: z.string().optional(),
  choice: z.enum(GitConflictChoice).optional(),
}).refine((value) => (value.content !== undefined) !== (value.choice !== undefined)
  && (value.choice === undefined || value.stage));

export type GitConflictSaveInput = z.infer<typeof gitConflictSaveSchema>;

export const gitOperationInputSchema = z.object({
  kind: z.enum(GitOperationKind),
  action: z.enum(GitOperationAction),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
});

export type GitOperationInput = z.infer<typeof gitOperationInputSchema>;

export const gitOperationMessageSchema = z.object({
  id: z.string().uuid(),
  message: z.string().optional(),
  cancel: z.boolean(),
}).refine((value) => value.cancel || value.message !== undefined);

export type GitOperationMessageInput = z.infer<typeof gitOperationMessageSchema>;
