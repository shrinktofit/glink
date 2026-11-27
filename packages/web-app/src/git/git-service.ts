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
  repositoryOverviewPath,
  type RepositoryOverview,
  type CommitGraphResponse,
  type FileDiffResponse,
  type GitCommitInput,
  type GitCommitDetail,
  type GitIndexAction,
  type WorktreeStatus,
  type ChangesSnapshot,
  gitCheckoutPlanPath,
  gitCheckoutDetachedPath,
  type GitCheckoutPlan,
  type GitCheckoutInput,
  type GitCheckoutResult,
  type GitCheckoutFailure,
} from '@glink/protocol/git';
import { GitCheckoutError } from './git-checkout-error';

export class GitService {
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

  getCommitDetail(repoPath: string, sha: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, sha });
    return this._request<GitCommitDetail>(`${commitDetailPath}?${query}`, { signal });
  }

  getCommitDiff(repoPath: string, sha: string, path: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ repoPath, sha, path });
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
