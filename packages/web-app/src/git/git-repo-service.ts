import type { InjectionKey } from 'vue';
import {
  commitGraphLimit,
  type GitCommitInput,
  type GitIndexAction,
  type GitIndexHunkInput,
  type GitIndexSelectionInput,
  type GitCheckoutInput,
  type BranchDeletionProgress,
  type GitPushTarget,
  type GitPushInput,
  type GitCheckoutBranchInput,
  type GitCreateBranchInput,
  type GitReplayTarget,
  type GitReplayInput,
  type GitReplayEvent,
  type GitResetInput,
  type GitSquashTarget,
  type GitSquashInput,
  type GitOperationEvent,
} from '@glink/protocol/git';
import type { GitService } from './git-service.js';

export const gitRepoServiceKey: InjectionKey<GitRepoService> = Symbol('gitRepoService');

export class GitRepoService {
  constructor(gitService: GitService, repoPath: string) {
    this.gitService = gitService;
    this.repoPath = repoPath;
  }

  readonly repoPath: string;
  readonly gitService: GitService;

  checkoutBranch(input: GitCheckoutBranchInput) {
    return this.gitService.checkoutBranch(this.repoPath, input);
  }

  createBranch(input: GitCreateBranchInput) {
    return this.gitService.createBranch(this.repoPath, input);
  }

  prepareReplay(input: GitReplayTarget, signal?: AbortSignal) {
    return this.gitService.prepareReplay(this.repoPath, input, signal);
  }

  replayCommits(
    input: GitReplayInput,
    onProgress: (progress: Extract<GitReplayEvent, { progress: unknown }>['progress']) => void,
  ) {
    return this.gitService.replayCommits(this.repoPath, input, onProgress);
  }

  prepareReset(target: string, signal?: AbortSignal) {
    return this.gitService.prepareReset(this.repoPath, target, signal);
  }

  prepareSquash(input: GitSquashTarget, signal?: AbortSignal) {
    return this.gitService.prepareSquash(this.repoPath, input, signal);
  }

  squashCommits(
    input: GitSquashInput, onEvent: (event: GitOperationEvent) => void, signal: AbortSignal,
  ) {
    return this.gitService.squashCommits(this.repoPath, input, onEvent, signal);
  }

  resetHead(input: GitResetInput) {
    return this.gitService.resetHead(this.repoPath, input);
  }

  getPushOptions(branch: string, signal?: AbortSignal) {
    return this.gitService.getPushOptions(this.repoPath, branch, signal);
  }

  previewPush(target: GitPushTarget, signal?: AbortSignal) {
    return this.gitService.previewPush(this.repoPath, target, signal);
  }

  push(input: GitPushInput, onProgress: (progress: string) => void) {
    return this.gitService.push(this.repoPath, input, onProgress);
  }

  fetch(remote?: string) {
    return this.gitService.fetch(this.repoPath, remote);
  }

  getPullRequestLinks(ids: readonly string[], signal?: AbortSignal) {
    return this.gitService.getPullRequestLinks(this.repoPath, ids, signal);
  }

  planBranchDeletion(
    branch: string, onProgress: (progress: BranchDeletionProgress) => void, signal: AbortSignal,
  ) {
    return this.gitService.planBranchDeletion(this.repoPath, branch, onProgress, signal);
  }

  checkBranchMerge(
    token: string, options: { pullRequest?: string; refresh?: boolean }, signal: AbortSignal,
  ) {
    return this.gitService.checkBranchMerge(token, options, signal);
  }

  deleteBranch(token: string) {
    return this.gitService.deleteBranch(token);
  }

  prepareCheckout(target: string, signal?: AbortSignal) {
    return this.gitService.prepareCheckout(this.repoPath, target, signal);
  }

  checkoutDetached(input: GitCheckoutInput) {
    return this.gitService.checkoutDetached(this.repoPath, input);
  }

  getRepositoryOverview(signal?: AbortSignal) {
    return this.gitService.getRepositoryOverview(this.repoPath, signal);
  }

  getCommitFiles(sha: string, signal?: AbortSignal) {
    return this.gitService.getCommitFiles(this.repoPath, sha, signal);
  }

  getCommitFile(sha: string, path: string, signal?: AbortSignal) {
    return this.gitService.getCommitFile(this.repoPath, sha, path, signal);
  }

  getCommitGraph(maxCommits = commitGraphLimit, signal?: AbortSignal) {
    return this.gitService.getCommitGraph(
      this.repoPath, Math.min(maxCommits, commitGraphLimit), signal,
    );
  }

  getWorktreeStatus(signal?: AbortSignal) {
    return this.gitService.getWorktreeStatus(this.repoPath, signal);
  }

  getCommitDetail(sha: string, signal?: AbortSignal, baseSha?: string) {
    return this.gitService.getCommitDetail(this.repoPath, sha, signal, baseSha);
  }

  getCommitDiff(sha: string, path: string, signal?: AbortSignal, baseSha?: string) {
    return this.gitService.getCommitDiff(this.repoPath, sha, path, signal, baseSha);
  }

  getFileDiff(path: string, staged: boolean, signal?: AbortSignal) {
    return this.gitService.getFileDiff(this.repoPath, path, staged, signal);
  }

  changeIndex(path: string, action: GitIndexAction) {
    return this.gitService.changeIndex(this.repoPath, path, action);
  }

  changeIndexHunk(input: GitIndexHunkInput) {
    return this.gitService.changeIndexHunk(this.repoPath, input);
  }

  changeIndexSelection(input: GitIndexSelectionInput) {
    return this.gitService.changeIndexSelection(this.repoPath, input);
  }

  changeAllIndex(action: GitIndexAction, directory?: string) {
    return this.gitService.changeAllIndex(this.repoPath, action, directory);
  }

  changeIndexPaths(paths: readonly string[], action: GitIndexAction) {
    return this.gitService.changeIndexPaths(this.repoPath, paths, action);
  }

  commit(input: GitCommitInput) {
    return this.gitService.commit(this.repoPath, input);
  }
}
