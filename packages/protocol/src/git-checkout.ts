export const gitCheckoutPlanPath = '/api/git/checkout-plan';
export const gitCheckoutDetachedPath = '/api/git/checkout-detached';

export interface GitCheckoutState {
  head?: string;
  branch?: string;
}

/** Protection depends on the destination commit, for both detached and branch checkouts. */
export interface GitCheckoutPlan {
  target: string;
  current: GitCheckoutState;
  /** Suggested backup name; present only when leaving HEAD would abandon commits. */
  backupBranch?: string;
}

export interface GitCheckoutInput {
  target: string;
  expected: GitCheckoutState;
  backupBranch?: string;
}

export interface GitCheckoutResult {
  head: string;
  backupBranch?: string;
}

export enum GitCheckoutIssue {
  stateChanged = 'state-changed',
  backupRequired = 'backup-required',
  branchExists = 'branch-exists',
  branchNameConflict = 'branch-name-conflict',
  invalidBranchName = 'invalid-branch-name',
  blocked = 'blocked',
  failed = 'failed',
}

export interface GitCheckoutFailure {
  issue: GitCheckoutIssue;
  /** A successfully created backup remains available even if checkout fails. */
  backupBranch?: string;
}
