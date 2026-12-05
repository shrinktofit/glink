import {
  CommitMergeReason,
  CommitMergeStatus,
  type CommitMergeResult,
} from '@glink/protocol/git';
import {
  mergedPullRequestSchema,
  mergedPullRequestDetailsSchema,
  pullRequestLinksSchema,
  type GitHostingRepository,
  type MergedPullRequest,
  type MergedPullRequestDetails,
} from '@glink/protocol/git-hosting';
import { runGit } from './run-git.ts';
import type { GitHostingService } from './git-hosting-service.ts';

export interface CommitMergeEvidence {
  origin?: string;
  head: string;
  retainedCommits: string[];
}

export interface CommitMergeInspection {
  result: CommitMergeResult;
  evidence?: CommitMergeEvidence;
}

export class CommitMergeChangedError extends Error {
  readonly status = 409;
}

export class CommitMergeService {
  constructor(hosting: GitHostingService) {
    this._hosting = hosting;
  }

  async inspect(
    repoPath: string, head: string,
    options: {
      excludedRefs?: string[];
      branch?: string;
      pullRequest?: string;
      refresh?: boolean;
      baseline?: { ref?: string };
    },
    signal: AbortSignal,
    onLocalResult?: (inspection: CommitMergeInspection) => void,
  ): Promise<CommitMergeInspection> {
    const excluded = options.excludedRefs ?? [];
    const refs = await this._refs(repoPath, excluded, signal);
    const commits = (await runGit(repoPath, ['rev-list', '--stdin'], {
      input: `${head}\n${refs.map((ref) => `^${ref}`).join('\n')}\n`,
      signal,
    })).trim().split(/\r?\n/).filter(Boolean);
    const result: CommitMergeResult = {
      status: commits.length ? CommitMergeStatus.unconfirmed : CommitMergeStatus.confirmed,
      head,
      total: commits.length,
      uncovered: commits.length,
      pullRequests: [],
    };
    let baselineCommits: string[] | undefined;
    if (options.baseline) {
      result.containingRefs = await this._containingRefs(repoPath, head, excluded, signal);
      result.baseline = { ref: options.baseline.ref, merged: false };
      if (options.baseline.ref) {
        try {
          result.baseline.commit = (await runGit(repoPath, [
            'rev-parse',
            '--quiet',
            '--verify',
            '--end-of-options',
            `${options.baseline.ref}^{commit}`,
          ], { signal })).trim();
        } catch (error: unknown) {
          signal.throwIfAborted();
          if ((error as { code?: number }).code !== 1) {
            throw error;
          }
        }
        if (result.baseline.commit) {
          baselineCommits = (await runGit(repoPath, ['rev-list', '--stdin'], {
            input: `${head}\n^${result.baseline.commit}\n`,
            signal,
          })).trim().split(/\r?\n/).filter(Boolean);
          result.baseline.merged = baselineCommits.length === 0;
        }
      }
    }
    const localEvidence = commits.length ? undefined : { head, retainedCommits: [head] };
    onLocalResult?.({ result: structuredClone(result), evidence: localEvidence });
    if (!commits.length && (!options.baseline || !result.baseline?.commit)
      && !options.pullRequest) {
      return { result, evidence: localEvidence };
    }
    const relevant = new Set(baselineCommits ?? commits);
    relevant.add(head);
    const unretained = new Set(commits);
    try {
      const match = await this._hosting.readRepository(repoPath, signal);
      const list = match?.repository.listMergedPullRequests?.bind(match.repository);
      const read = match?.repository.getMergedPullRequest?.bind(match.repository);
      if (!match || !list || !read) {
        result.reason = CommitMergeReason.unsupported;
        return { result, evidence: localEvidence };
      }
      const { repository, context, origin } = match;
      let cache = this._cache.get(repository);
      if (!cache) {
        cache = { details: new Map() };
        this._cache.set(repository, cache);
      }
      if (options.refresh) {
        cache.recent = undefined;
      }
      let ids: string[];
      if (options.pullRequest) {
        const input = options.pullRequest.trim();
        const id = /^[1-9]\d*$/.test(input) ? input : /\/([1-9]\d*)\/?$/.exec(new URL(input).pathname)?.[1];
        if (!id) {
          throw new Error('A pull request number or URL is required.');
        }
        if (!/^[1-9]\d*$/.test(input)) {
          const supplied = new URL(input);
          const expected = new URL(repository.getPullRequestUrl(id)!);
          if (supplied.origin !== expected.origin
            || supplied.pathname.replace(/\/$/, '') !== expected.pathname.replace(/\/$/, '')) {
            throw new Error('The pull request URL belongs to another repository.');
          }
        }
        ids = [id];
      } else {
        if (!cache.recent || cache.recent.expires <= Date.now()) {
          const pending = list(context).then((value) =>
            value.map((pull) => mergedPullRequestSchema.parse(pull)));
          cache.recent = { expires: Date.now() + 30000, pending };
          pending.catch(() => {
            if (cache.recent?.pending === pending) {
              cache.recent = undefined;
            }
          });
        }
        const recent = await cache.recent.pending;
        ids = recent.filter((pull) => relevant.has(pull.head)
          || (!!options.baseline && pull.mergeCommit === head)
          || (!!options.branch && pull.sourceBranch === options.branch.replace(/^refs\/heads\//, '')))
          .slice(0, 5).map((pull) => pull.id);
      }
      const covered = new Set<string>();
      const baselineCovered = new Set<string>();
      for (const id of new Set(ids)) {
        signal.throwIfAborted();
        context.signal.throwIfAborted();
        let pending = cache.details.get(id);
        if (!pending) {
          pending = read(id, context).then((value) => value
            ? mergedPullRequestDetailsSchema.parse(value)
            : undefined);
          cache.details.set(id, pending);
          const request = pending;
          request.then((value) => {
            if (!value?.complete && cache.details.get(id) === request) {
              cache.details.delete(id);
            }
          }, () => {
            if (cache.details.get(id) === request) {
              cache.details.delete(id);
            }
          });
        }
        const pull = await pending;
        if (!pull) {
          continue;
        }
        if (!pull.complete) {
          result.reason = CommitMergeReason.incomplete;
          continue;
        }
        const retainingRefs = await this._containingRefs(
          repoPath,
          pull.mergeCommit,
          excluded,
          signal,
        );
        if (!retainingRefs.length) {
          result.reason = CommitMergeReason.notRetained;
          continue;
        }
        const included = pull.commits.filter((commit) => unretained.has(commit));
        const representsHead = pull.mergeCommit === head
          || (pull.head === head && pull.commits.includes(head));
        const relevantCommits = pull.commits.filter((commit) => relevant.has(commit));
        if (!included.length && !(options.baseline && (representsHead || relevantCommits.length))) {
          continue;
        }
        const inBaseline = !!result.baseline?.ref
          && retainingRefs.includes(result.baseline.ref);
        if (result.baseline?.merged && !inBaseline) {
          continue;
        }
        if (result.baseline && inBaseline) {
          relevantCommits.forEach((commit) => baselineCovered.add(commit));
          if (representsHead || (baselineCommits?.length
            && baselineCovered.size === baselineCommits.length)) {
            result.baseline.merged = true;
          }
        }
        included.forEach((commit) => covered.add(commit));
        const url = pullRequestLinksSchema.parse({
          links: { [id]: repository.getPullRequestUrl(id) },
        }).links[id];
        result.pullRequests.push({
          id,
          url,
          mergeCommit: pull.mergeCommit,
          baseBranch: pull.baseBranch,
          retainingRefs,
        });
        if (result.baseline?.merged || (covered.size === commits.length
          && (!options.baseline || !result.baseline?.commit))) {
          break;
        }
      }
      if (result.baseline?.merged) {
        result.pullRequests = result.pullRequests.filter((pull) =>
          pull.retainingRefs.includes(result.baseline!.ref!));
      }
      result.uncovered = result.baseline?.merged ? 0 : commits.length - covered.size;
      if (!result.uncovered) {
        result.status = CommitMergeStatus.confirmed;
        result.reason = undefined;
        return { result,
          evidence: localEvidence ?? { origin,
            head,
            retainedCommits: result.pullRequests.map((pull) => pull.mergeCommit) } };
      }
      if (covered.size) {
        result.status = CommitMergeStatus.partial;
        result.reason = CommitMergeReason.additionalCommits;
      } else {
        result.reason ??= CommitMergeReason.noMatch;
      }
      return { result };
    } catch (cause: unknown) {
      signal.throwIfAborted();
      result.reason = CommitMergeReason.requestFailed;
      result.detail = cause instanceof Error ? cause.message : String(cause);
      return { result, evidence: localEvidence };
    }
  }

  async validate(repoPath: string, evidence: CommitMergeEvidence, excludedRefs: string[] = []) {
    if (evidence.origin !== undefined) {
      const origin = (await runGit(repoPath, ['remote', 'get-url', 'origin'])).trim();
      if (origin !== evidence.origin) {
        throw new CommitMergeChangedError('origin 已变化，请重新检查合并记录。');
      }
    }
    for (const commit of evidence.retainedCommits) {
      if (!(await this._containingRefs(repoPath, commit, excludedRefs)).length) {
        throw new CommitMergeChangedError('提交已没有保留引用，请重新确认删除。');
      }
    }
  }

  private readonly _hosting: GitHostingService;
  private readonly _cache = new WeakMap<GitHostingRepository, {
    recent?: { expires: number; pending: Promise<MergedPullRequest[]> };
    details: Map<string, Promise<MergedPullRequestDetails | undefined>>;
  }>();

  private async _refs(repoPath: string, excluded: string[], signal?: AbortSignal) {
    const output = await runGit(repoPath, [
      'for-each-ref',
      '--format=%(refname)%00%(symref)',
      'refs/heads/',
      'refs/remotes/',
      'refs/tags/',
    ], { signal });
    return output.trim().split(/\r?\n/).map((line) => line.split('\0'))
      .filter(([name, symbolic]) => name && !symbolic && !excluded.includes(name))
      .map(([name]) => name);
  }

  private async _containingRefs(
    repoPath: string, commit: string, excluded: string[], signal?: AbortSignal,
  ) {
    const kind = await runGit(repoPath, ['cat-file', '--batch-check=%(objecttype)'], {
      input: `${commit}\n`,
      signal,
    });
    if (kind.trim() !== 'commit') {
      return [];
    }
    const output = await runGit(repoPath, [
      'for-each-ref',
      `--contains=${commit}`,
      '--format=%(refname)%00%(symref)',
      'refs/heads/',
      'refs/remotes/',
      'refs/tags/',
    ], { signal });
    return output.trim().split(/\r?\n/).map((line) => line.split('\0'))
      .filter(([name, symbolic]) => name && !symbolic && !excluded.includes(name))
      .map(([name]) => name);
  }
}
