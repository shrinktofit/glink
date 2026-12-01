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
  worktreeStatusPath,
  worktreeModificationPath,
  repositoryOverviewPath,
  gitFetchPath,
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
} from '@glink/protocol/git';
import { GitCheckoutError } from './git-checkout-error.js';
import { readJsonEvents } from '../read-json-events.js';
import { pullRequestLinksPath, pullRequestLinksSchema } from '@glink/protocol/git-hosting';

export class GitService {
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
