import type { PreflightState } from './preflight';

export const branchDeletionPath = '/api/branch-deletion';

export enum BranchDeletionCheck {
  branch = 'branch',
  worktrees = 'worktrees',
  workspaces = 'workspaces',
  commits = 'commits',
  merged = 'merged',
}

export const branchDeletionChecks = [
  { id: BranchDeletionCheck.branch, description: '检查本地分支及当前提交' },
  { id: BranchDeletionCheck.worktrees, description: '检查所有工作树的分支占用' },
  { id: BranchDeletionCheck.workspaces, description: '检查所有工作区的关联及基线引用' },
  { id: BranchDeletionCheck.commits, description: '检查提交是否有其它保留引用' },
  { id: BranchDeletionCheck.merged, description: '检查 Git 安全删除条件' },
];

export interface BranchDeletionProgress {
  id: BranchDeletionCheck;
  state: PreflightState;
  detail?: string;
}

export interface BranchDeletionPlan {
  branch: string;
  commit: string;
  retainingRefs: string[];
  checks: BranchDeletionProgress[];
  /** Only a successful preflight grants a one-use confirmation token. */
  token?: string;
}

export type BranchDeletionEvent = { progress: BranchDeletionProgress }
  | { plan: BranchDeletionPlan } | { error: string };

export interface BranchDeletionResult {
  branch: string;
  commit: string;
}
