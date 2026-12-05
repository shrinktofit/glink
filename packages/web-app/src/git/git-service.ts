import {
  commitDetailPath,
  commitFilesPath,
  commitFilePath,
  type GitCommitFilesResponse,
  type GitCommitFileResponse,
  commitDiffPath,
  commitGraphPath,
  fileDiffPath,
  gitCommitPath,
  gitIndexPath,
  gitIndexPathsPath,
  gitIndexAllPath,
  gitDiscardPath,
  worktreeStatusPath,
  worktreeModificationPath,
  repositoryOverviewPath,
  gitFetchPath,
  gitPushOptionsPath,
  gitPushPreviewPath,
  gitPushPath,
  type GitPushOptions,
  type GitPushTarget,
  type GitPushInput,
  type GitPushResult,
  type GitPushEvent,
  type RepositoryOverview,
  type CommitGraphResponse,
  type FileDiffResponse,
  gitIndexHunkPath,
  gitIndexSelectionPath,
  type GitIndexHunkInput,
  type GitIndexSelectionInput,
  type GitCommitInput,
  type GitCommitDetail,
  type GitIndexAction,
  type WorktreeStatus,
  type WorktreeModificationStatus,
  type ChangesSnapshot,
  gitCheckoutPlanPath,
  gitCheckoutDetachedPath,
  type GitCheckoutPlan,
  type GitCheckoutInput,
  type GitCheckoutResult,
  type GitCheckoutFailure,
  branchDeletionPath,
  type BranchDeletionEvent,
  type BranchDeletionPlan,
  type BranchDeletionProgress,
  type BranchDeletionResult,
  gitCheckoutBranchPath,
  gitCreateBranchPath,
  gitReplayPath,
  gitResetPath,
  type GitCheckoutBranchInput,
  type GitCreateBranchInput,
  type GitCreateBranchResult,
  type GitReplayTarget,
  type GitReplayInput,
  type GitReplayPlan,
  type GitReplayEvent,
  type GitReplayResult,
  type GitResetInput,
  type GitResetPlan,
  gitConflictPath,
  gitOperationPath,
  gitOperationMessagePath,
  type GitConflictSaveInput,
  type GitOperationInput,
  type GitOperationEvent,
  type GitOperationResult,
  type GitOperationMessageInput,
  gitSquashPath,
  type GitSquashTarget,
  type GitSquashInput,
  type GitSquashPlan,
} from '@glink/protocol/git';
import { GitCheckoutError } from './git-checkout-error.js';
import { readJsonEvents } from '../read-json-events.js';
import { pullRequestLinksPath, pullRequestLinksSchema } from '@glink/protocol/git-hosting';
import { commitMergeResultSchema } from '@glink/protocol/git';

export class GitService {
  discardChanges(repoPath: string, paths: readonly string[]) {
    return this._request<ChangesSnapshot>(gitDiscardPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, paths }),
    });
  }

  saveConflict(repoPath: string, input: GitConflictSaveInput) {
    return this._request<ChangesSnapshot>(gitConflictPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  submitOperationMessage(input: GitOperationMessageInput) {
    return this._request<void>(gitOperationMessagePath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  runOperation(
    repoPath: string, input: GitOperationInput,
    onEvent: (event: GitOperationEvent) => void,
    signal: AbortSignal,
  ): Promise<GitOperationResult> {
    return this._runOperation(gitOperationPath, repoPath, input, onEvent, signal);
  }

  prepareSquash(repoPath: string, input: GitSquashTarget, signal?: AbortSignal) {
    return this._request<GitSquashPlan>(`${gitSquashPath}/preview`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  squashCommits(
    repoPath: string, input: GitSquashInput,
    onEvent: (event: GitOperationEvent) => void, signal: AbortSignal,
  ) {
    return this._runOperation(gitSquashPath, repoPath, input, onEvent, signal);
  }

  checkoutBranch(repoPath: string, input: GitCheckoutBranchInput) {
    return this._request<GitCheckoutResult>(gitCheckoutBranchPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  createBranch(repoPath: string, input: GitCreateBranchInput) {
    return this._request<GitCreateBranchResult>(gitCreateBranchPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  prepareReplay(repoPath: string, input: GitReplayTarget, signal?: AbortSignal) {
    return this._request<GitReplayPlan>(`${gitReplayPath}/preview`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  async replayCommits(
    repoPath: string, input: GitReplayInput,
    onProgress: (progress: Extract<GitReplayEvent, { progress: unknown }>['progress']) => void,
  ): Promise<GitReplayResult> {
    const response = await fetch(gitReplayPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
    const interrupted = 'The operation response was interrupted. Check HEAD and local changes.';
    let result: GitReplayResult | undefined;
    for await (const event of readJsonEvents<GitReplayEvent>(response, interrupted)) {
      if ('progress' in event) {
        onProgress(event.progress);
      } else if ('result' in event) {
        result = event.result;
      } else {
        throw new Error(event.error);
      }
    }
    if (!result) {
      throw new Error(interrupted);
    }
    return result;
  }

  prepareReset(repoPath: string, target: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, target });
    return this._request<GitResetPlan>(`/api/git/reset-plan?${query}`, { signal });
  }

  resetHead(repoPath: string, input: GitResetInput) {
    return this._request<{ head: string }>(gitResetPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  getPushOptions(repoPath: string, branch: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, branch });
    return this._request<GitPushOptions>(`${gitPushOptionsPath}?${query}`, { signal });
  }

  previewPush(repoPath: string, target: GitPushTarget, signal?: AbortSignal) {
    return this._request<GitPushResult>(gitPushPreviewPath, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...target }),
    });
  }

  async push(
    repoPath: string, input: GitPushInput, onProgress: (progress: string) => void,
  ): Promise<GitPushResult> {
    const response = await fetch(gitPushPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
    const interrupted = 'Push connection interrupted. Check the remote before retrying.';
    let result: GitPushResult | undefined;
    for await (const event of readJsonEvents<GitPushEvent>(response, interrupted)) {
      if ('progress' in event) {
        onProgress(event.progress);
      } else if ('result' in event) {
        result = event.result;
      } else {
        throw new Error(event.error);
      }
    }
    if (!result) {
      throw new Error(interrupted);
    }
    return result;
  }

  fetch(repoPath: string, remote?: string) {
    return this._request<void>(gitFetchPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, remote }),
    });
  }

  async getPullRequestLinks(repoPath: string, ids: readonly string[], signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath });
    for (const id of ids) {
      query.append('id', id);
    }
    return pullRequestLinksSchema.parse(
      await this._request<unknown>(`${pullRequestLinksPath}?${query}`, { signal }),
    );
  }

  async planBranchDeletion(
    repoPath: string,
    branch: string,
    onProgress: (progress: BranchDeletionProgress) => void,
    signal: AbortSignal,
  ): Promise<BranchDeletionPlan> {
    const response = await fetch(`${branchDeletionPath}/preflight`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, branch }),
    });
    const interrupted = '分支预检连接提前结束，请重新检查。';
    let plan: BranchDeletionPlan | undefined;
    for await (const event of readJsonEvents<BranchDeletionEvent>(response, interrupted)) {
      if ('progress' in event) {
        onProgress(event.progress);
      } else if ('plan' in event) {
        plan = event.plan;
      } else {
        throw new Error(event.error);
      }
    }
    if (!plan) {
      throw new Error(interrupted);
    }
    return plan;
  }

  async checkBranchMerge(
    token: string, options: { pullRequest?: string; refresh?: boolean }, signal: AbortSignal,
  ) {
    return commitMergeResultSchema.parse(await this._request<unknown>(
      `${branchDeletionPath}/merge-check`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, ...options }),
      },
    ));
  }

  deleteBranch(token: string) {
    return this._request<BranchDeletionResult>(`${branchDeletionPath}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
  }

  prepareCheckout(repoPath: string, target: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, target });
    return this._request<GitCheckoutPlan>(`${gitCheckoutPlanPath}?${query}`, { signal });
  }

  checkoutDetached(repoPath: string, input: GitCheckoutInput) {
    return this._request<GitCheckoutResult>(gitCheckoutDetachedPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  getCommitFiles(repoPath: string, sha: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, sha });
    return this._request<GitCommitFilesResponse>(`${commitFilesPath}?${query}`, { signal });
  }

  getCommitFile(repoPath: string, sha: string, path: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, sha, path });
    return this._request<GitCommitFileResponse>(`${commitFilePath}?${query}`, { signal });
  }

  getRepositoryOverview(repoPath: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath });
    return this._request<RepositoryOverview>(`${repositoryOverviewPath}?${query}`, { signal });
  }

  getCommitDetail(repoPath: string, sha: string, signal?: AbortSignal, baseSha?: string) {
    const query = new URLSearchParams({ repoPath, sha });
    if (baseSha) {
      query.set('base', baseSha);
    }
    return this._request<GitCommitDetail>(`${commitDetailPath}?${query}`, { signal });
  }

  getCommitDiff(
    repoPath: string, sha: string, path: string, signal?: AbortSignal, baseSha?: string,
  ) {
    const query = new URLSearchParams({ repoPath, sha, path });
    if (baseSha) {
      query.set('base', baseSha);
    }
    return this._request<FileDiffResponse>(`${commitDiffPath}?${query}`, { signal });
  }

  getCommitGraph(
    repoPath: string, limit: number, signal?: AbortSignal,
  ): Promise<CommitGraphResponse> {
    const query = new URLSearchParams({ repoPath, limit: String(limit) });
    return this._request<CommitGraphResponse>(`${commitGraphPath}?${query}`, { signal });
  }

  getWorktreeStatus(repoPath: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath });
    return this._request<WorktreeStatus>(`${worktreeStatusPath}?${query}`, { signal });
  }

  getWorktreeModification(repoPath: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath });
    return this._request<WorktreeModificationStatus>(`${worktreeModificationPath}?${query}`, { signal });
  }

  getFileDiff(repoPath: string, path: string, staged: boolean, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, path, staged: String(staged) });
    return this._request<FileDiffResponse>(`${fileDiffPath}?${query}`, { signal });
  }

  changeIndex(repoPath: string, path: string, action: GitIndexAction) {
    return this._request<ChangesSnapshot>(gitIndexPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, path, action }),
    });
  }

  changeIndexHunk(repoPath: string, input: GitIndexHunkInput) {
    return this._request<ChangesSnapshot>(gitIndexHunkPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  changeIndexSelection(repoPath: string, input: GitIndexSelectionInput) {
    return this._request<ChangesSnapshot>(gitIndexSelectionPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  changeAllIndex(repoPath: string, action: GitIndexAction, directory?: string) {
    return this._request<ChangesSnapshot>(gitIndexAllPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, action, directory }),
    });
  }

  changeIndexPaths(repoPath: string, paths: readonly string[], action: GitIndexAction) {
    return this._request<ChangesSnapshot>(gitIndexPathsPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, paths, action }),
    });
  }

  commit(repoPath: string, input: GitCommitInput) {
    return this._request<void>(gitCommitPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  private async _runOperation(
    path: string, repoPath: string, input: GitOperationInput | GitSquashInput,
    onEvent: (event: GitOperationEvent) => void, signal: AbortSignal,
  ): Promise<GitOperationResult> {
    const response = await fetch(path, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
    const interrupted = 'Git operation response interrupted. Refresh before retrying.';
    let result: GitOperationResult | undefined;
    for await (const event of readJsonEvents<GitOperationEvent>(response, interrupted)) {
      onEvent(event);
      if ('result' in event) {
        result = event.result;
      } else if ('error' in event) {
        throw new Error(event.error);
      }
    }
    if (!result) {
      throw new Error(interrupted);
    }
    return result;
  }

  private async _request<T>(url: string, init: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    if (!response.ok) {
      const { error, checkout } = await response.json() as {
        error: string;
        checkout?: GitCheckoutFailure;
      };
      if (checkout) {
        throw new GitCheckoutError(error, checkout);
      }
      throw new Error(error);
    }
    return response.json() as Promise<T>;
  }
}
