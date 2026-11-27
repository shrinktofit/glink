import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import process from 'node:process';
import {
  BranchDeletionCheck,
  branchDeletionChecks,
  GitRevisionKind,
  PreflightState,
  type BranchDeletionPlan,
  type BranchDeletionProgress,
  type BranchDeletionResult,
} from '@glink/protocol/git';
import { gitIndexPath, withGitIndices } from '../git/index-queue.ts';
import { runGit } from '../git/run-git.ts';
import { WorkspaceError } from './workspace-error.ts';
import type { WorkspaceStore } from './workspace-store.ts';

async function readCommonDirectory(path: string, signal?: AbortSignal) {
  const directory = await realpath((await runGit(path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ], { signal })).trim());
  return process.platform === 'win32' ? directory.toLowerCase() : directory;
}

interface PreparedBranchDeletion {
  repoPath: string;
  commonDir: string;
  indexPaths: string[];
  comparisonRef?: string;
  comparisonCommit?: string;
  plan: BranchDeletionPlan;
}

/** Coordinates Git's branch protections with Glink's persisted workspace references. */
export class BranchDeletionService {
  constructor(store: WorkspaceStore) {
    this._store = store;
  }

  async plan(
    repoPath: string,
    branch: string,
    onProgress: (progress: BranchDeletionProgress) => void,
    signal?: AbortSignal,
  ): Promise<BranchDeletionPlan> {
    const prepared = await this._inspect(repoPath, branch, onProgress, signal);
    signal?.throwIfAborted();
    if (prepared.plan.checks.every((check) => check.state === PreflightState.ok)) {
      prepared.plan.token = randomUUID();
      // Discard abandoned confirmations without persisting deletion capabilities.
      if (this._plans.size >= 100) {
        this._plans.delete(this._plans.keys().next().value!);
      }
      this._plans.set(prepared.plan.token, prepared);
    }
    return prepared.plan;
  }

  async delete(token: string): Promise<BranchDeletionResult> {
    const prepared = this._plans.get(token);
    if (!prepared) {
      throw new WorkspaceError('删除计划已失效，请重新检查。', 409);
    }
    this._plans.delete(token);
    return this._store.mutate(() => withGitIndices(prepared.indexPaths, async () => {
      const current = await this._inspect(prepared.repoPath, prepared.plan.branch);
      const blocked = current.plan.checks.find((check) => check.state !== PreflightState.ok);
      if (blocked) {
        throw new WorkspaceError(blocked.detail ?? '分支现在不能安全删除，请重新检查。', 409);
      }
      if (current.commonDir !== prepared.commonDir
        || current.plan.commit !== prepared.plan.commit
        || current.comparisonRef !== prepared.comparisonRef
        || current.comparisonCommit !== prepared.comparisonCommit) {
        throw new WorkspaceError('分支或合并检查目标已变化，请重新检查并确认。', 409);
      }
      // Git rechecks worktree occupancy and merge safety; never fall back to -D.
      await runGit(prepared.repoPath, [
        'branch',
        '--delete',
        '--',
        prepared.plan.branch,
      ]);
      return { branch: prepared.plan.branch, commit: prepared.plan.commit };
    }));
  }

  private readonly _store: WorkspaceStore;
  private readonly _plans = new Map<string, PreparedBranchDeletion>();

  private async _inspect(
    repoPath: string,
    branch: string,
    onProgress?: (progress: BranchDeletionProgress) => void,
    signal?: AbortSignal,
  ): Promise<PreparedBranchDeletion> {
    const plan: BranchDeletionPlan = {
      branch,
      commit: '',
      retainingRefs: [],
      checks: [],
    };
    const prepared: PreparedBranchDeletion = {
      repoPath,
      commonDir: '',
      indexPaths: [],
      plan,
    };
    const ref = `refs/heads/${branch}`;

    for (const { id } of branchDeletionChecks) {
      signal?.throwIfAborted();
      onProgress?.({ id, state: PreflightState.inProgress });
      let detail: string | undefined;
      let state = PreflightState.ok;
      try {
        switch (id) {
        case BranchDeletionCheck.branch: {
          await runGit(repoPath, ['check-ref-format', ref], { signal });
          const refs = await runGit(repoPath, [
            'for-each-ref',
            '--format=%(refname)%00%(objectname)%00%(symref)',
            ref,
          ], { signal });
          const entry = refs.trim().split(/\r?\n/).map((line) => line.split('\0'))
            .find(([name]) => name === ref);
          if (!entry || entry[2]) {
            throw new Error('所选本地分支不存在，或不是独立分支引用。');
          }
          plan.commit = (await runGit(repoPath, [
            'rev-parse',
            '--verify',
            '--end-of-options',
            `${ref}^{commit}`,
          ], { signal })).trim();
          prepared.commonDir = await readCommonDirectory(repoPath, signal);
          break;
        }
        case BranchDeletionCheck.worktrees: {
          const listing = await runGit(repoPath, [
            'worktree',
            'list',
            '--porcelain',
            '-z',
          ], { signal });
          const entries = listing.split('\0\0').filter(Boolean).map((entry) => entry.split('\0'));
          const occupied = entries.filter((fields) => fields.includes(`branch ${ref}`));
          if (occupied.length) {
            const paths = occupied.map((fields) =>
              fields.find((field) => field.startsWith('worktree '))!.slice(9));
            throw new Error('分支正被以下工作树使用：\n' + paths.join('\n'));
          }
          for (const fields of entries.filter((fields) => !fields.includes('bare'))) {
            const path = fields.find((field) => field.startsWith('worktree '))!.slice(9);
            prepared.indexPaths.push(await gitIndexPath(path, signal));
          }
          break;
        }
        case BranchDeletionCheck.workspaces: {
          const catalog = await this._store.catalog();
          const references: string[] = [];
          const directories = new Map<string, string>();
          for (const workspace of catalog.workspaces) {
            signal?.throwIfAborted();
            const document = await this._store.get(workspace.id);
            for (const project of document.projects) {
              const uses: string[] = [];
              if (project.binding.kind === GitRevisionKind.branch
                && project.binding.revision === ref) {
                uses.push('关联');
              }
              if (project.baseline?.ref === ref) {
                uses.push('基线');
              }
              if (!uses.length) {
                continue;
              }
              let directory = directories.get(project.worktreePath);
              if (!directory) {
                // Git identifies the repository shared by linked worktrees and submodules.
                directory = await readCommonDirectory(project.worktreePath, signal);
                directories.set(project.worktreePath, directory);
              }
              if (directory === prepared.commonDir) {
                references.push(`工作区「${document.name}」 → 项目「${project.name}」 → ${uses.join('、')}`);
              }
            }
          }
          if (references.length) {
            throw new Error('以下工作区项目仍引用此分支，请先修改项目配置：\n' + references.join('\n'));
          }
          break;
        }
        case BranchDeletionCheck.commits: {
          const refs = await runGit(repoPath, [
            'for-each-ref',
            `--contains=${plan.commit}`,
            '--format=%(refname)%00%(symref)',
            'refs/heads/',
            'refs/remotes/',
            'refs/tags/',
          ], { signal });
          plan.retainingRefs = refs.trim().split(/\r?\n/)
            .map((line) => line.split('\0'))
            .filter(([name, symbolic]) => name && name !== ref && !symbolic)
            .map(([name]) => name);
          if (!plan.retainingRefs.length) {
            throw new Error('此分支的提交没有其它分支或标签保留，删除后可能丢失。Detached HEAD 和 reflog 不计入保留引用。');
          }
          break;
        }
        case BranchDeletionCheck.merged: {
          const listing = await runGit(repoPath, [
            'for-each-ref',
            '--format=%(refname)%00%(upstream)',
            ref,
          ], { signal });
          const upstream = listing.trim().split(/\r?\n/).map((line) => line.split('\0'))
            .find(([name]) => name === ref)?.[1];
          prepared.comparisonRef = upstream?.length ? upstream : 'HEAD';
          prepared.comparisonCommit = (await runGit(repoPath, [
            'rev-parse',
            '--verify',
            '--end-of-options',
            `${prepared.comparisonRef}^{commit}`,
          ], { signal })).trim();
          try {
            await runGit(repoPath, [
              'merge-base',
              '--is-ancestor',
              plan.commit,
              prepared.comparisonCommit,
            ], { signal });
          } catch (error: unknown) {
            if ((error as { code?: number }).code !== 1) {
              throw error;
            }
            throw new Error(`此分支尚未完全合入 ${prepared.comparisonRef}，不能安全删除。`, {
              cause: error,
            });
          }
          break;
        }
        }
      } catch (cause: unknown) {
        signal?.throwIfAborted();
        state = PreflightState.error;
        detail = cause instanceof Error ? cause.message : String(cause);
      }
      const progress = { id, state, detail };
      plan.checks.push(progress);
      onProgress?.(progress);
      // Later checks require an existing, validated branch in a known Git repository.
      if (id === BranchDeletionCheck.branch && state === PreflightState.error) {
        break;
      }
    }
    return prepared;
  }
}
