import {
  WorktreePreflightCheck,
  PreflightState,
  WorktreeDeletionPhase,
  WorktreeDeletionState,
  CommitMergeStatus,
  type CommitMergeResult,
  type WorktreeDeletionProgress,
  type WorktreePreflightProgress,
  type WorkspaceWorktreeDeletionInspection,
  type WorkspaceWorktreeDeletionPlan,
  type WorktreeDeletionCandidate,
  type WorktreeDeletionReview,
  type WorktreeDeletionReviewPlan,
  type WorktreeDeletionCheckResult,
} from '@glink/protocol/git';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { WorktreeDeletionPlan, WorktreeDeletionResult } from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import {
  containsPath,
  deleteWorktree,
  inspectRemoval,
  pathIdentity,
  diskIdentity,
  sameDiskIdentity,
  WorktreeRemovalError,
  type RemovalTarget,
} from '../git/worktree-removal.ts';
import { withGitIndices } from '../git/index-queue.ts';
import { WorkspaceStore } from './workspace-store.ts';
import { WorktreeDeletionJournal } from './worktree-deletion-journal.ts';
import { CommitMergeService, type CommitMergeEvidence } from '../git/commit-merge-service.ts';

interface PreparedDeletion {
  plan: WorktreeDeletionPlan;
  targets: RemovalTarget[];
  paths: string[];
  workspaceId?: string;
  rejectNewChanges: boolean;
  mergeEvidence: Map<string, CommitMergeEvidence>;
}

export class WorktreeDeletionService {
  constructor(store: WorkspaceStore, merges: CommitMergeService) {
    this._store = store;
    this._merges = merges;
    this._journal = new WorktreeDeletionJournal(store.home);
  }

  async plan(
    path: string, onProgress?: (progress: WorktreePreflightProgress) => void, signal?: AbortSignal,
  ) {
    let active = WorktreePreflightCheck.topology;
    const report = (progress: WorktreePreflightProgress) => {
      if (progress.state === PreflightState.inProgress) {
        active = progress.id;
      }
      onProgress?.(progress);
    };
    try {
      if (typeof path !== 'string' || !path) {
        throw new WorktreeRemovalError('worktreePath is required.');
      }
      return this._remember(await this._prepare([path], report, signal));
    } catch (error: unknown) {
      if (!signal?.aborted) {
        report({ id: active, state: PreflightState.error, detail: String(error) });
      }
      throw error;
    }
  }

  async inspectWorkspace(
    id: string, signal?: AbortSignal, projectIds?: readonly string[],
  ): Promise<WorkspaceWorktreeDeletionInspection> {
    const workspace = await this._store.get(id);
    if (projectIds && (!projectIds.length || projectIds.some((id) =>
      !workspace.projects.some((project) => project.id === id)))) {
      throw new WorktreeRemovalError('删除范围包含不存在的工作区项目，请重新选择。');
    }
    const documents = await this._readDocuments(signal);
    const roots = workspace.projects
      .filter((project) => !projectIds || projectIds.includes(project.id))
      .map((project) => project.worktreePath);
    const paths = [...new Map([
      ...roots,
      ...documents.flatMap((document) => document.projects.map((project) => project.worktreePath))
        .filter((path) => roots.some((root) => containsPath(root, path))),
    ].map((path) => [pathIdentity(path), path])).values()];
    const inspected = await this._inspectPaths(paths, signal);
    const entries = inspected.map((entry) => {
      const { target, error } = entry;
      const path = entry.path.replaceAll('\\', '/');
      const targets = target ? [target] : [];
      const references = documents.flatMap((document) => document.projects.filter((project) =>
        pathIdentity(project.worktreePath) === pathIdentity(path)).map((project) => ({
        workspaceId: document.id,
        workspaceName: document.name,
        projectId: project.id,
        projectName: project.name,
        worktreePath: project.worktreePath,
      })));
      const names = workspace.projects.filter((project) =>
        pathIdentity(project.worktreePath) === pathIdentity(path)).map((project) => project.name);
      const candidate: WorkspaceWorktreeDeletionInspection['candidates'][number] = {
        path,
        projectNames: [...new Set(names.length
          ? names
          : references.filter((reference) =>
            pathIdentity(reference.worktreePath) === pathIdentity(path))
            .map((reference) => reference.projectName))],
        worktrees: this._publicWorktrees(targets),
        references,
        error,
      };
      if (!candidate.projectNames.length) {
        candidate.projectNames.push(basename(path));
      }
      return { candidate, targets };
    });
    const token = randomUUID();
    if (this._workspacePlans.size >= 100) {
      this._workspacePlans.delete(this._workspacePlans.keys().next().value!);
    }
    this._workspacePlans.set(token, {
      id,
      entries,
      documents,
      mergeEvidence: new Map(),
    });
    return { token, candidates: entries.map((entry) => entry.candidate) };
  }

  planWorkspace(id: string, token: string, paths: string[]) {
    const inspection = this._workspacePlans.get(token);
    if (inspection?.id !== id || !paths.length) {
      throw new WorktreeRemovalError('删除检查已失效，请重新检查。');
    }
    const selected = [...new Map(paths.map((path) => [pathIdentity(path), path])).values()];
    for (const path of selected) {
      if (!inspection.entries.some((entry) =>
        pathIdentity(entry.candidate.path) === pathIdentity(path))) {
        throw new WorktreeRemovalError('只能选择已检查且可删除的工作树。');
      }
    }
    const entries = inspection.entries.filter((entry) =>
      selected.some((path) => containsPath(path, entry.candidate.path)));
    for (const entry of entries) {
      if (entry.candidate.error) {
        throw new WorktreeRemovalError(entry.candidate.error);
      }
    }
    const targets = [...new Map(entries.flatMap((entry) => entry.targets)
      .map((target) => [pathIdentity(target.path), target])).values()]
      .sort((a, b) => b.path.length - a.path.length || pathIdentity(a.path)
        .localeCompare(pathIdentity(b.path)))
      .map((target, _index, all) => ({
        ...target,
        repositoryDataOwner: target.repositoryDataOwner && all.some((owner) =>
          pathIdentity(owner.path) === pathIdentity(target.repositoryDataOwner!))
          ? target.repositoryDataOwner
          : undefined,
      }));
    const prepared = this._describe(selected, targets, inspection.documents, undefined, id);
    prepared.rejectNewChanges = true;
    for (const target of targets) {
      const evidence = inspection.mergeEvidence.get(pathIdentity(target.path));
      if (evidence && !target.repositoryDataOwner) {
        prepared.mergeEvidence.set(pathIdentity(target.path), evidence);
      }
    }
    return this._remember(prepared);
  }

  async planWorkspaceDeletion(
    id: string, projectIds: readonly string[], signal: AbortSignal,
  ): Promise<WorkspaceWorktreeDeletionPlan> {
    const inspection = await this.inspectWorkspace(id, signal, projectIds);
    try {
      const selectedIds = [...new Set(projectIds)];
      const paths = inspection.candidates.filter((candidate) =>
        candidate.references.some((reference) => reference.workspaceId === id
          && selectedIds.includes(reference.projectId)))
        .map((candidate) => candidate.path);
      const candidates = await Promise.all(inspection.candidates.map(async (candidate) => {
        const target = candidate.worktrees[0];
        const others = [...new Set(candidate.references.filter((reference) =>
          reference.workspaceId !== id).map((reference) => reference.workspaceName))];
        const merge = target?.state === WorktreeDeletionState.checkout
          && target.head && !candidate.error && !others.length
          ? await this.checkMerge(inspection.token, candidate.path, {}, signal)
          : undefined;
        return this._reviewCandidate(candidate, merge, {
          state: others.length ? PreflightState.error : PreflightState.ok,
          detail: others.length ? `其它工作区仍引用：${others.join(', ')}` : '无其它工作区引用。',
        }, inspection.candidates.map((entry) => entry.path));
      }));
      signal.throwIfAborted();
      const result: WorkspaceWorktreeDeletionPlan = {
        workspaceId: id,
        projectIds: selectedIds,
        candidates,
      };
      if (!candidates.some((candidate) => Object.values(candidate.checks)
        .some((check) => check.state === PreflightState.error))) {
        result.token = this.planWorkspace(id, inspection.token, paths).token;
      }
      return result;
    } finally {
      this._workspacePlans.delete(inspection.token);
    }
  }

  deleteWorkspaceWorktrees(token: string) {
    if (!this._plans.get(token)?.workspaceId) {
      throw new WorktreeRemovalError('工作区工作树删除计划已失效，请重新预检。');
    }
    return this.safeDeleteWorktree(token);
  }

  async planWorktreeDeletion(
    path: string, signal: AbortSignal,
  ): Promise<WorktreeDeletionReviewPlan> {
    const prepared = await this._prepare([path], undefined, signal);
    prepared.rejectNewChanges = true;
    const { token } = this._remember(prepared);
    try {
      const candidates = await Promise.all(prepared.targets.map(async (target) => {
        const references = prepared.plan.references.filter((reference) =>
          pathIdentity(reference.worktreePath) === pathIdentity(target.path));
        const names = [...new Set(references.map((reference) => reference.projectName))];
        const candidate: WorktreeDeletionCandidate = {
          path: target.path,
          projectNames: names.length ? names : [basename(target.path)],
          worktrees: this._publicWorktrees([target]),
          references,
        };
        const merge = target.state === WorktreeDeletionState.checkout && target.head
          && !target.repositoryDataOwner
          ? await this.checkMerge(token, target.path, {}, signal)
          : undefined;
        return this._reviewCandidate(candidate, merge, {
          state: references.length ? PreflightState.warn : PreflightState.ok,
          detail: references.length
            ? '将移除以下工作区的项目及依赖记录：'
            + references.map((reference) =>
              `${reference.workspaceName} / ${reference.projectName}`).join('、')
            : '没有 Glink 工作区引用。',
        }, prepared.targets.map((entry) => entry.path));
      }));
      signal.throwIfAborted();
      return { token, candidates };
    } catch (error: unknown) {
      this._plans.delete(token);
      throw error;
    }
  }

  deleteWorktreeByPath(token: string) {
    const prepared = this._plans.get(token);
    if (!prepared?.rejectNewChanges || prepared.workspaceId) {
      throw new WorktreeRemovalError('按路径删除工作树的计划已失效，请重新预检。');
    }
    return this.safeDeleteWorktree(token);
  }

  async checkMerge(
    token: string, path: string, options: { pullRequest?: string; refresh?: boolean },
    signal: AbortSignal,
    onUpdate?: (result: CommitMergeResult) => void,
  ) {
    const plan = this._plans.get(token);
    const inspection = this._workspacePlans.get(token);
    const targets = plan?.targets ?? inspection?.entries.flatMap((entry) => entry.targets);
    const target = targets?.find((target) => pathIdentity(target.path) === pathIdentity(path));
    const evidence = plan?.mergeEvidence ?? inspection?.mergeEvidence;
    if (target?.state !== WorktreeDeletionState.checkout || !target.head || !evidence) {
      throw new WorktreeRemovalError('删除检查已失效，或工作树不能查询合并记录。');
    }
    const key = pathIdentity(target.path);
    evidence.delete(key);
    const workspace = inspection
      ? inspection.documents.find((document) => document.id === inspection.id)
      : plan?.workspaceId ? await this._store.get(plan.workspaceId) : undefined;
    const project = workspace?.projects.find((project) =>
      pathIdentity(project.worktreePath) === pathIdentity(target.path));
    const checked = await this._merges.inspect(target.path, target.head, {
      ...options,
      branch: target.branch,
      baseline: workspace ? { ref: project?.baseline?.ref } : undefined,
    }, signal, (local) => {
      if (!signal.aborted) {
        if (local.evidence) {
          evidence.set(key, local.evidence);
        }
        onUpdate?.(local.result);
      }
    });
    signal.throwIfAborted();
    if (checked.evidence) {
      evidence.set(key, checked.evidence);
    }
    return checked.result;
  }

  async safeDeleteWorktree(
    token: string, onProgress?: (progress: WorktreeDeletionProgress) => void,
  ): Promise<WorktreeDeletionResult> {
    const prepared = this._plans.get(token);
    if (!prepared) {
      throw new WorktreeRemovalError('删除计划已失效，请重新确认。');
    }
    this._plans.delete(token);
    let completed = 0;
    const report = (phase: WorktreeDeletionPhase, worktreePath?: string, detail?: string) => {
      onProgress?.({
        phase,
        worktreePath,
        detail,
        completed,
        total: prepared.targets.length,
      });
    };
    report(WorktreeDeletionPhase.queued);
    return this._store.mutate(() => withGitIndices(
      prepared.targets.map((target) => target.indexPath), async () => {
        report(WorktreeDeletionPhase.revalidate);
        const current = await this._prepare(
          prepared.paths, undefined, undefined, prepared.workspaceId,
        );
        const sameScope = current.targets.length === prepared.targets.length
          && current.targets.every((target, index) => {
            const previous = prepared.targets[index];
            return target.state === previous.state && target.main === previous.main
              && sameDiskIdentity(target.directory, previous.directory)
              && sameDiskIdentity(target.gitDirectory, previous.gitDirectory)
              && target.submoduleCommit === previous.submoduleCommit
              && ([
                'path',
                'gitDir',
                'commonDir',
                'indexPath',
              ] as const).every((key) =>
                pathIdentity(target[key]) === pathIdentity(previous[key]));
          });
        if (!sameScope) {
          throw new WorktreeRemovalError('工作树或 Git 数据的删除范围已变化，请重新确认。');
        }
        if (current.targets.some((target, index) => {
          const previous = prepared.targets[index];
          return target.head !== previous.head
            || (previous.survivingRefs.length > 0 && target.survivingRefs.length === 0);
        })) {
          throw new WorktreeRemovalError('工作树 HEAD 或提交保留情况已变化，请重新确认。');
        }
        if (prepared.rejectNewChanges && current.targets.some((target, index) =>
          target.changes && !prepared.targets[index].changes)) {
          throw new WorktreeRemovalError('工作树出现了新的未提交修改，请重新检查。');
        }
        const references = current.plan.references;
        if (references.length !== prepared.plan.references.length
          || references.some((reference, index) => {
            const previous = prepared.plan.references[index];
            return reference.workspaceId !== previous.workspaceId
              || reference.projectId !== previous.projectId
              || pathIdentity(reference.worktreePath) !== pathIdentity(previous.worktreePath);
          })) {
          throw new WorktreeRemovalError('引用此删除范围的工作区项目已变化，请重新确认。');
        }
        for (const target of current.targets) {
          const evidence = prepared.mergeEvidence.get(pathIdentity(target.path));
          if (evidence) {
            await this._merges.validate(target.path, evidence);
          }
        }
        const result: WorktreeDeletionResult = {
          deleted: [],
          remaining: current.targets.map((target) => target.path),
          recordErrors: [],
        };
        for (const target of current.targets) {
          try {
            await this._journal.begin(target);
            await deleteWorktree(target, (phase) => report(phase, target.path));
            result.deleted.push(target.path);
            result.remaining.shift();
            completed++;
            report(WorktreeDeletionPhase.deleted, target.path);
          } catch (error: unknown) {
            result.failed = { path: target.path, error: String(error) };
            try {
              if (await this._journal.residue(target.path)) {
                result.failed.partial = true;
                result.failed.error += '\n工作树内容已删除，清理残留前请解除目录占用并重新预检。';
              }
            } catch (inspectionError: unknown) {
              result.failed.error += `\n删除后的状态检查：${String(inspectionError)}`;
            }
            report(WorktreeDeletionPhase.failed, target.path, result.failed.error);
            break;
          }
        }
        report(WorktreeDeletionPhase.records);
        result.recordErrors = await this._forget(result.deleted);
        if (result.recordErrors.length) {
          const cleanupToken = randomUUID();
          this._recordCleanup.set(cleanupToken, result.deleted);
          result.cleanupToken = cleanupToken;
        }
        return result;
      },
    ));
  }

  retryRecordCleanup(token: string) {
    return this._store.mutate(async () => {
      const paths = this._recordCleanup.get(token);
      if (!paths) {
        throw new WorktreeRemovalError('记录清理请求不存在。');
      }
      const recordErrors = await this._forget(paths);
      if (!recordErrors.length) {
        this._recordCleanup.delete(token);
      }
      return { recordErrors };
    });
  }

  private readonly _store: WorkspaceStore;
  private readonly _merges: CommitMergeService;
  private readonly _journal: WorktreeDeletionJournal;
  private readonly _plans = new Map<string, PreparedDeletion>();
  private readonly _recordCleanup = new Map<string, string[]>();
  private readonly _workspacePlans = new Map<string, {
    id: string;
    entries: Array<{
      candidate: WorkspaceWorktreeDeletionInspection['candidates'][number];
      targets: RemovalTarget[];
    }>;
    documents: WorkspaceDocument[];
    mergeEvidence: Map<string, CommitMergeEvidence>;
  }>();

  private _remember(prepared: PreparedDeletion) {
    prepared.plan.token = randomUUID();
    if (this._plans.size >= 100) {
      this._plans.delete(this._plans.keys().next().value!);
    }
    this._plans.set(prepared.plan.token, prepared);
    return prepared.plan;
  }

  private _checkHome(targets: readonly RemovalTarget[]) {
    if (targets.some((target) => containsPath(target.path, this._store.home))) {
      throw new WorktreeRemovalError('删除范围包含 Glink Home，不能删除。');
    }
  }

  private async _readDocuments(signal?: AbortSignal) {
    const catalog = await this._store.catalog();
    const documents: WorkspaceDocument[] = [];
    for (const workspace of catalog.workspaces) {
      signal?.throwIfAborted();
      documents.push(await this._store.get(workspace.id));
    }
    return documents;
  }

  private _references(targets: readonly RemovalTarget[], documents: readonly WorkspaceDocument[]) {
    return documents.flatMap((document) => document.projects.filter((project) =>
      targets.some((target) => containsPath(target.path, project.worktreePath)))
      .map((project) => ({
        workspaceId: document.id,
        workspaceName: document.name,
        projectId: project.id,
        projectName: project.name,
        worktreePath: project.worktreePath,
      }))).sort((a, b) => a.workspaceId.localeCompare(b.workspaceId)
        || a.projectId.localeCompare(b.projectId));
  }

  private _publicWorktrees(targets: readonly RemovalTarget[]) {
    return targets.map(({
      path,
      state,
      main,
      mainWorktreePath,
      branch,
      head,
      survivingRefs,
      detached,
      changes,
      repositoryDataOwner,
      submoduleParent,
    }) => ({
      path,
      state,
      main,
      mainWorktreePath,
      branch,
      head,
      survivingRefs,
      detached,
      changes,
      repositoryDataOwner,
      submoduleParent,
    }));
  }

  private _reviewCandidate(
    candidate: WorktreeDeletionCandidate, merge: CommitMergeResult | undefined,
    references: WorktreeDeletionCheckResult, paths: readonly string[],
  ): WorktreeDeletionReview {
    const target = candidate.worktrees[0];
    const repositoryDataOwner = target?.repositoryDataOwner;
    const deletingRepositoryData = !!repositoryDataOwner && paths.some((path) =>
      pathIdentity(path) === pathIdentity(repositoryDataOwner));
    let mergeCheck: WorktreeDeletionCheckResult;
    if (!target) {
      mergeCheck = { state: PreflightState.error, detail: candidate.error! };
    } else if (target.state === WorktreeDeletionState.residue) {
      mergeCheck = { state: PreflightState.note, detail: '工作树内容已删除，待清理空目录和项目记录。' };
    } else if (target.state === WorktreeDeletionState.uninitializedSubmodule) {
      mergeCheck = { state: PreflightState.ok, detail: '子模块未初始化，没有已检出的提交。' };
    } else if (!target.head) {
      mergeCheck = { state: PreflightState.ok, detail: '尚无提交。' };
    } else if (deletingRepositoryData) {
      mergeCheck = {
        state: PreflightState.warn,
        detail: '将删除该仓库的 Git 数据，其中的本地引用无法在删除后保留提交。',
      };
    } else if (!merge) {
      mergeCheck = { state: PreflightState.pending, detail: '存在阻塞项，未查询合并记录。' };
    } else if (merge.baseline?.merged) {
      mergeCheck = { state: PreflightState.ok, detail: `已合并到基线 ${merge.baseline.ref}` };
    } else {
      const refs = [...new Set([
        ...target.survivingRefs,
        ...(merge.containingRefs ?? []),
        ...merge.pullRequests.flatMap((pull) => pull.retainingRefs),
      ])];
      const baseline = merge.baseline?.ref;
      const baselineDetail = baseline
        ? merge.baseline?.commit
          ? `尚未确认合并到基线 ${baseline}`
          : `基线引用 ${baseline} 不存在。`
        : '未设置基线引用。';
      mergeCheck = {
        state: merge.status === CommitMergeStatus.confirmed
          ? PreflightState.note
          : PreflightState.warn,
        detail: (merge.status === CommitMergeStatus.confirmed
          ? `提交已被 ${refs.join(', ')} 包含；`
          : `仍有 ${merge.uncovered} 个提交未确认被保留或合入；`)
        + baselineDetail + (merge.detail ? ` ${merge.detail}` : ''),
      };
    }
    const review: WorktreeDeletionReview = {
      ...candidate,
      merge,
      checks: {
        references,
        changes: {
          state: !target
            ? PreflightState.error
            : target.changes ? PreflightState.warn : PreflightState.ok,
          detail: !target
            ? candidate.error!
            : target.changes ? '存在未提交或未跟踪的修改。' : '无本地修改。',
        },
        merge: mergeCheck,
      },
    };
    if (target?.state === WorktreeDeletionState.checkout
      && deletingRepositoryData && !target.submoduleParent) {
      review.checks.repository = {
        state: PreflightState.warn,
        detail: '将同时删除本地仓库及其提交历史、分支、标签和贮藏。',
      };
    }
    return review;
  }

  private async _prepare(
    paths: string[], report?: (progress: WorktreePreflightProgress) => void, signal?: AbortSignal,
    workspaceId?: string,
  ): Promise<PreparedDeletion> {
    report?.({ id: WorktreePreflightCheck.topology, state: PreflightState.inProgress });
    const documents = await this._readDocuments(signal);
    const inspected = await this._inspectPaths([
      ...paths,
      ...documents.flatMap((document) => document.projects.map((project) => project.worktreePath))
        .filter((path) => paths.some((root) => containsPath(root, path))),
    ], signal);
    const targets = [];
    for (const entry of inspected) {
      if (entry.error !== undefined) {
        throw new WorktreeRemovalError(entry.error);
      }
      targets.push(entry.target!);
    }
    report?.({ id: WorktreePreflightCheck.topology, state: PreflightState.ok });
    report?.({ id: WorktreePreflightCheck.references, state: PreflightState.inProgress });
    return this._describe(paths, targets, documents, report, workspaceId);
  }

  private async _inspectPaths(paths: string[], signal?: AbortSignal) {
    const entries = new Map<string, {
      path: string;
      target?: RemovalTarget;
      error?: string;
    }>();
    for (const path of [...paths].sort((a, b) => a.length - b.length)) {
      signal?.throwIfAborted();
      const key = pathIdentity(path);
      if (entries.has(key)) {
        continue;
      }
      try {
        const residue = await this._journal.residue(path);
        const targets = residue ? [residue] : await inspectRemoval(path, signal);
        this._checkHome(targets);
        for (const target of targets) {
          const current = pathIdentity(target.path) === key
            ? target
            : await this._journal.residue(target.path) ?? target;
          entries.set(pathIdentity(current.path), { path: current.path, target: current });
        }
      } catch (error: unknown) {
        signal?.throwIfAborted();
        entries.set(key, { path, error: String(error) });
      }
    }
    return [...entries.values()].sort((a, b) => b.path.length - a.path.length
      || pathIdentity(a.path).localeCompare(pathIdentity(b.path)));
  }

  private _describe(
    paths: string[], targets: RemovalTarget[], documents: WorkspaceDocument[],
    report?: (progress: WorktreePreflightProgress) => void,
    workspaceId?: string,
  ): PreparedDeletion {
    const references = this._references(targets, documents);
    if (workspaceId) {
      const others = [...new Set(references.filter((reference) =>
        reference.workspaceId !== workspaceId).map((reference) => reference.workspaceName))];
      if (others.length) {
        throw new WorktreeRemovalError(`其他工作区仍引用此工作树：${others.join('、')}`);
      }
    }
    for (const document of documents) {
      if (document.id === workspaceId) {
        continue;
      }
      const included = new Set(document.projects.filter((project) => targets.some((target) =>
        containsPath(target.path, project.worktreePath),
      )).map((project) => project.id));
      for (const edge of document.connections) {
        if (included.has(edge.to) && !included.has(edge.from)) {
          const parent = this._store.project(document, edge.from);
          const child = this._store.project(document, edge.to);
          throw new WorktreeRemovalError(
            `工作区「${document.name}」中的项目「${parent.name}」`
            + `仍依赖项目「${child.name}」，不能删除工作树。`,
          );
        }
      }
    }
    report?.({ id: WorktreePreflightCheck.references, state: PreflightState.ok });
    report?.({ id: WorktreePreflightCheck.review, state: PreflightState.inProgress });
    const warnings = targets.flatMap((target) => [
      ...(target.state === WorktreeDeletionState.checkout
        && target.repositoryDataOwner && !target.submoduleParent
        ? [`${target.path}：将删除本地仓库数据。`]
        : []),
      ...(target.changes ? [`${target.path}：存在未提交或未跟踪的修改。`] : []),
      ...(target.state === WorktreeDeletionState.checkout
        && (!target.repositoryDataOwner || target.submoduleParent)
        && target.head && !target.survivingRefs.length
        ? [`${target.path}：当前提交没有删除后仍保留的引用，可能丢失。`]
        : []),
    ]);
    report?.({ id: WorktreePreflightCheck.review,
      state: warnings.length ? PreflightState.warn : PreflightState.ok,
      detail: warnings.length ? warnings.join('\n') : undefined });
    return {
      paths,
      targets,
      workspaceId,
      rejectNewChanges: false,
      mergeEvidence: new Map(),
      plan: {
        token: '',
        worktreePath: paths[0],
        worktrees: this._publicWorktrees(targets),
        references,
      },
    };
  }

  private async _forget(paths: string[]) {
    const errors: WorktreeDeletionResult['recordErrors'] = [];
    if (!paths.length) {
      return errors;
    }
    for (const path of paths) {
      try {
        if (await diskIdentity(path)) {
          throw new WorktreeRemovalError(`删除后目录重新出现，请重新检查再清理项目记录：${path}`);
        }
      } catch (error: unknown) {
        errors.push({ workspaceId: 'worktree-deletions', error: String(error) });
      }
    }
    if (errors.length) {
      return errors;
    }
    let catalog;
    try {
      catalog = await this._store.catalog();
    } catch (error: unknown) {
      return [{ workspaceId: 'state.yaml', error: String(error) }];
    }
    for (const workspace of catalog.workspaces) {
      try {
        await this._store.forgetDeletedWorktrees(await this._store.get(workspace.id), paths);
      } catch (error: unknown) {
        errors.push({ workspaceId: workspace.id, error: String(error) });
      }
    }
    if (!errors.length) {
      for (const path of paths) {
        try {
          await this._journal.finish(path);
        } catch (error: unknown) {
          errors.push({ workspaceId: 'worktree-deletions', error: String(error) });
        }
      }
    }
    return errors;
  }
}
