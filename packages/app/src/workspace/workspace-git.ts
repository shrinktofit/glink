import { lstat, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { GitRevisionKind, type GitCommit } from '@glink/protocol/git';
import type {
  WorkspaceProject,
  WorkspaceProjectStatus,
} from '@glink/protocol/workspace';
import { readWorktreeStatus } from '../git/worktree.ts';
import { runGit } from '../git/run-git.ts';
import { readSubmodulePaths } from '../git/read-changes.ts';
import { crossesDirectoryLink } from '../git/submodule-path.ts';
import { readHistoryBaseline, readReferenceCommit } from './project-references.ts';
import { WorkspaceError } from './workspace-error.ts';

export async function hasWorktree(path: string) {
  try {
    await lstat(join(path, '.git'));
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/** A saved checkout may have been replaced by a link since registration. */
export async function hasRegisteredWorktree(project: WorkspaceProject) {
  const path = project.worktreePath;
  return await hasWorktree(path) && relative(path, await realpath(path)) === '';
}

export async function requireRegisteredWorktree(project: WorkspaceProject) {
  if (!await hasRegisteredWorktree(project)) {
    throw new WorkspaceError('工作树不可用、尚未初始化或路径已变为链接。', 409);
  }
}

async function discoverSubmodules(root: string, index: string) {
  const submodules: Array<{ path: string; sha: string }> = [];
  for (const entry of index.split('\0')) {
    const match = /^160000 ([a-f0-9]+) 0\t(.*)$/s.exec(entry);
    if (match && !await crossesDirectoryLink(root, match[2])) {
      submodules.push({ path: match[2], sha: match[1] });
    }
  }
  return submodules;
}

/** Workspace refresh compares these paths with automatic project connections. */
export async function workspaceSubmodulePaths(root: string, paths: readonly string[]) {
  const discovered: string[] = [];
  for (const path of paths) {
    if (!await crossesDirectoryLink(root, path)) {
      discovered.push(path);
    }
  }
  return discovered;
}

export async function inspectWorktree(path: string) {
  if (!(await hasWorktree(path))) {
    throw new Error(`Not an initialized worktree: ${path}`);
  }
  const canonical = (await realpath(path)).replaceAll('\\', '/');
  const [
    root,
    head,
    branch,
    index,
  ] = await Promise.all([
    runGit(canonical, ['rev-parse', '--show-toplevel']),
    runGit(canonical, [
      'log',
      '--ignore-missing',
      'HEAD',
      '-1',
      '--format=%H',
    ]),
    runGit(canonical, ['branch', '--show-current']),
    runGit(canonical, ['ls-files', '--stage', '-z']),
  ]);
  if (root.trim().toLowerCase() !== canonical.toLowerCase()) {
    throw new Error('Select a worktree root.');
  }
  return {
    path: canonical,
    head: head.trim() || undefined,
    branch: branch.trim() || undefined,
    submodules: await discoverSubmodules(canonical, index),
  };
}

async function hasCommonAncestor(
  path: string, baseline: string, head: string, signal?: AbortSignal,
) {
  try {
    await runGit(path, ['merge-base', baseline, head], { signal });
    return true;
  } catch (error: unknown) {
    signal?.throwIfAborted();
    if ((error as { code?: number }).code === 1) {
      return false;
    }
    throw error;
  }
}

export async function readProjectStatus(
  project: WorkspaceProject, signal?: AbortSignal,
): Promise<WorkspaceProjectStatus> {
  await requireRegisteredWorktree(project);
  const [status, submodulePaths] = await Promise.all([
    readWorktreeStatus(project.worktreePath, signal),
    readSubmodulePaths(project.worktreePath, signal),
  ]);
  let baseAmendBlockedReason: string | undefined;
  let aheadCount: number | undefined;
  const baselineCommit = project.baseline?.commit;
  const { head } = status;
  if (!head) {
    baseAmendBlockedReason = '需要有效的 HEAD 才能修订。';
  } else if (head === baselineCommit) {
    aheadCount = 0;
  } else if (baselineCommit) {
    const counts = await runGit(project.worktreePath, [
      'rev-list',
      '--left-right',
      '--count',
      `${baselineCommit}...${head}`,
    ], { signal });
    const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
    aheadCount = ahead;
    if (ahead > 0 && behind > 0) {
      // Branches can advance independently. Explicit commit and tag baselines stay strict.
      const ref = project.baseline?.ref;
      if (!ref || !/^refs\/(heads|remotes)\//.test(ref)) {
        baseAmendBlockedReason = 'HEAD 必须位于固定基线之后才能修订。';
      } else if (!await hasCommonAncestor(project.worktreePath, baselineCommit, head, signal)) {
        baseAmendBlockedReason = 'HEAD 与基线没有可确认的共同祖先，不能修订。';
      }
    }
  }
  if (aheadCount === 0) {
    baseAmendBlockedReason = '基线已包含当前 HEAD，不能修订。';
  }
  let bindingMismatch: boolean;
  if (project.binding.kind === GitRevisionKind.commit) {
    bindingMismatch = project.binding.revision !== head;
  } else if (project.binding.revision.startsWith('refs/heads/')) {
    bindingMismatch = project.binding.revision !== `refs/heads/${status.branch ?? ''}`;
  } else {
    const boundCommit = await readReferenceCommit(
      project.worktreePath, project.binding.revision, signal,
    );
    bindingMismatch = !boundCommit || boundCommit !== head;
  }
  return {
    ...status,
    projectId: project.id,
    baselineCommit,
    aheadCount,
    baseAmendBlockedReason,
    bindingMismatch,
    amendBlockedReason: baseAmendBlockedReason ?? status.amendBlockedReason,
    submodulePaths: await workspaceSubmodulePaths(project.worktreePath, submodulePaths),
  };
}

export async function readProjectCommits(
  project: WorkspaceProject, signal?: AbortSignal,
): Promise<GitCommit[]> {
  await requireRegisteredWorktree(project);
  const baseline = await readHistoryBaseline(project, signal);
  const output = await runGit(project.worktreePath, [
    'log',
    '--ignore-missing',
    '--topo-order',
    '--max-count=500',
    '--no-show-signature',
    '--format=%H%x00%P%x00%s%x00%an%x00%aI',
    '-z',
    baseline ? `${baseline}..HEAD` : 'HEAD',
  ], { signal });
  const fields = output.split('\0');
  const commits: GitCommit[] = [];
  for (let index = 0; index < fields.length - 1; index += 5) {
    commits.push({
      sha: fields[index],
      parents: fields[index + 1] ? fields[index + 1].split(' ') : [],
      subject: fields[index + 2],
      author: fields[index + 3],
      authoredAt: fields[index + 4],
    });
  }
  return commits;
}
