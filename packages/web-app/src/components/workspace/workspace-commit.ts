import type { WorkspaceProject, WorkspaceProjectStatus } from '@glink/protocol/workspace';

export interface WorkspaceCommitCandidate {
  id: string;
  name: string;
  stagedCount: number;
  empty: boolean;
  blockedReason?: string;
  completed?: boolean;
}

export function workspaceCommitCandidates(
  projects: readonly WorkspaceProject[],
  statuses: readonly WorkspaceProjectStatus[],
  amend: boolean,
  message: string,
  waitingReason: string,
  disabledReason: string,
): WorkspaceCommitCandidate[] {
  const byId = new Map(statuses.map((status) => [status.projectId, status]));
  return projects.map((project) => {
    const status = byId.get(project.id);
    let blockedReason: string | undefined;
    if (!project.enabled) {
      blockedReason = disabledReason;
    } else if (!status) {
      blockedReason = waitingReason;
    } else if (status.error) {
      blockedReason = status.error;
    } else if (amend && (!status.head || status.baselineCommit !== project.baseline?.commit)) {
      blockedReason = waitingReason;
    } else {
      blockedReason = amend ? status.amendBlockedReason : status.commitBlockedReason;
    }
    const stagedCount = status?.staged.length ?? 0;
    return {
      id: project.id,
      name: project.name,
      stagedCount,
      empty: stagedCount === 0 && (!amend || message.trim() === status?.headMessage?.trim()),
      blockedReason,
    };
  });
}

export function canCommitCandidate(candidate: WorkspaceCommitCandidate) {
  return !candidate.empty && !candidate.blockedReason && !candidate.completed;
}
