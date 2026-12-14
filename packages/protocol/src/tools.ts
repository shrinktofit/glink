import { z } from 'zod';
import { GitRevisionKind } from './git.js';
import type {
  WorkspaceWorktreeDeletionPlan,
  WorktreeDeletionReviewPlan,
  WorktreeDeletionResult,
} from './worktree-deletion.ts';
import {
  type WorkspaceDocument,
  type WorkspaceSummary,
  type WorktreeMembership,
} from './workspace.js';

export const toolsPath = '/api/tools';

export enum GlinkToolName {
  listWorkspaces = 'list_workspaces',
  findWorkspacesByWorktree = 'find_workspaces_by_worktree',
  getWorkspace = 'get_workspace',
  createWorkspace = 'create_workspace',
  removeWorkspace = 'remove_workspace',
  addProject = 'add_project',
  removeProject = 'remove_project',
  updateProject = 'update_project',
  syncWorkspace = 'sync_workspace',
  planWorkspaceWorktreeDeletion = 'plan_workspace_worktree_deletion',
  executeWorkspaceWorktreeDeletion = 'execute_workspace_worktree_deletion',
  planWorktreeDeletion = 'plan_worktree_deletion',
  executeWorktreeDeletion = 'execute_worktree_deletion',
}

export enum ToolAccess {
  read = 'read',
  write = 'write',
}

export interface ToolDefinition {
  description: string;
  access: ToolAccess;
  inputSchema: z.ZodObject;
}

const identifier = z.string().min(1);

const workspaceId = {
  workspaceId: identifier,
};

const projectId = {
  ...workspaceId,
  projectId: identifier,
};

const binding = z.strictObject({
  kind: z.enum(GitRevisionKind),
  revision: z.string().trim().min(1),
});

/** Transport-independent declarations; loading the catalog performs no I/O. */
export const workspaceTools = {
  [GlinkToolName.listWorkspaces]: {
    description: 'List registered Glink workspaces with IDs, names and project counts. Read-only.',
    access: ToolAccess.read,
    inputSchema: z.strictObject({}),
  },

  [GlinkToolName.findWorkspacesByWorktree]: {
    description: 'Find every saved Glink workspace and project for one absolute worktree root. '
      + 'Returns matches with workspaceId, workspaceName, projectId, projectName and worktreePath. '
      + 'Existing aliases match the real root. Does not match by containment or shared Git '
      + 'repository. Read-only, without synchronizing submodules or checking Git status.',
    access: ToolAccess.read,
    inputSchema: z.strictObject({ worktreePath: z.string().min(1) }),
  },

  [GlinkToolName.getWorkspace]: {
    description: 'Read saved projects, paths, pinned baselines (commit and optional source ref), '
      + 'associations, Settled states '
      + 'and dependencies. Does not refresh Git status or synchronize submodules; '
      + 'use sync_workspace explicitly.',
    access: ToolAccess.read,
    inputSchema: z.strictObject(workspaceId),
  },

  [GlinkToolName.createWorkspace]: {
    description: 'Create a Glink workspace from existing worktrees. Automatically includes '
      + 'their submodules without following directory symlinks or junctions. '
      + 'Does not create Git worktrees or branches.',
    access: ToolAccess.write,
    inputSchema: z.strictObject({
      name: z.string().trim().min(1),
      worktreePaths: z.array(z.string().min(1)),
      dependencies: z.array(
        z.strictObject({
          fromPath: z.string().min(1),
          toPath: z.string().min(1),
        }),
      ).optional(),
    }),
  },

  [GlinkToolName.removeWorkspace]: {
    description: 'Remove a Glink workspace configuration. '
      + 'Keeps every Git repository and worktree on disk.',
    access: ToolAccess.write,
    inputSchema: z.strictObject(workspaceId),
  },

  [GlinkToolName.addProject]: {
    description: 'Add an existing worktree to a workspace. Automatic submodule discovery '
      + 'skips directory symlinks and junctions. Add shared targets explicitly if needed. '
      + 'Optional parentId establishes a manual dependency from that project to the added project.',
    access: ToolAccess.write,
    inputSchema: z.strictObject({
      ...workspaceId,
      worktreePath: z.string().min(1),
      parentId: identifier.optional(),
    }),
  },

  [GlinkToolName.removeProject]: {
    description: 'Remove a project and its incident dependency edges from the workspace only. '
      + 'Does not delete files. A submodule project cannot be removed before its parent.',
    access: ToolAccess.write,
    inputSchema: z.strictObject(projectId),
  },

  [GlinkToolName.updateProject]: {
    description: 'Atomically patch only supplied Glink project fields. '
      + 'Association changes do not checkout Git. Named associations use full refs/heads/, '
      + 'refs/remotes/ or refs/tags/ names. '
      + 'baseline pins a commit SHA with an optional source ref. Workspace history follows '
      + 'the local ref unless it is missing or is this worktree\'s current branch. '
      + 'Refreshing history leaves the saved SHA unchanged. '
      + 'Use null to clear baseline. '
      + 'enabled controls participation in this workspace. When disabling requires confirmation, '
      + 'review the returned reasons with the user before retrying with confirmDisable=true. '
      + 'manualDependencyIds replaces manual outgoing '
      + 'dependencies; automatic submodule edges stay.',
    access: ToolAccess.write,
    inputSchema: z.strictObject({
      ...projectId,
      changes: z.strictObject({
        name: z.string().trim().min(1).optional(),
        enabled: z.boolean().optional(),
        confirmDisable: z.boolean().optional(),
        settled: z.boolean().optional(),
        baseline: z.strictObject({
          commit: z.string().trim().regex(/^[a-f0-9]{4,64}$/i),
          ref: z.string().trim().min(1).optional(),
        }).nullable().optional(),
        binding: binding.optional(),
        manualDependencyIds: z.array(identifier).optional(),
      }).refine(
        (value) => Object.keys(value).length > 0,
        'Supply at least one project field.',
      ),
    }),
  },

  [GlinkToolName.syncWorkspace]: {
    description: 'Discover and persist automatic submodule projects and dependency edges '
      + 'in a workspace. Skips directory symlinks and junctions, retaining existing projects. '
      + 'Does not checkout, stage, commit, clean or delete worktrees.',
    access: ToolAccess.write,
    inputSchema: z.strictObject(workspaceId),
  },

  [GlinkToolName.planWorkspaceWorktreeDeletion]: {
    description: 'Plan physical deletion of selected projects\' worktrees from a workspace. '
      + 'Requires workspaceId and a non-empty projectIds array, even when selecting all projects. '
      + 'Reads Git and merged PR records without changing files or workspace configuration. '
      + 'Returns the expanded scope including nested worktrees/submodules and per-target checks. '
      + 'Errors such as other workspace references block execution and no token is issued. '
      + 'Dirty worktrees, unretained commits and independent repository data loss are warnings; '
      + 'commits retained outside the baseline are notes. '
      + 'Review the complete scope and warnings against the user\'s authorization '
      + 'before executing. '
      + 'A returned token is single-use and bound to this workspace deletion scope.',
    access: ToolAccess.read,
    inputSchema: z.strictObject({
      ...workspaceId,
      projectIds: z.array(identifier).min(1),
    }),
  },

  [GlinkToolName.executeWorkspaceWorktreeDeletion]: {
    description: 'Execute a reviewed workspace worktree deletion using only the token from '
      + 'plan_workspace_worktree_deletion. Requires user authorization for the entire reviewed '
      + 'scope and risks. Permanently deletes the worktrees including local changes, untracked '
      + 'and ignored files, and removes their workspace project/dependency records. '
      + 'Keeps the workspace itself and Git branches outside deleted repository data. '
      + 'Revalidates the scope, HEADs, references and newly dirty worktrees before deleting. '
      + 'The token is consumed even if revalidation fails. Returns deleted paths, remaining paths, '
      + 'the first failure and workspace record cleanup errors; inspect every field for partial '
      + 'success. An admitted deletion continues if the caller disconnects. After interruption, '
      + 'read the workspace and verify disk state before creating a fresh plan. '
      + 'Never replay a token.',
    access: ToolAccess.write,
    inputSchema: z.strictObject({ token: identifier }),
  },

  [GlinkToolName.planWorktreeDeletion]: {
    description: 'Plan physical deletion of a Git worktree by absolute root path, including '
      + 'worktrees not registered in Glink. Does not register the worktree or change files. '
      + 'Expands nested registered worktrees and submodules. Reports local changes, commit '
      + 'retention, repository data loss and all affected Glink projects. External project '
      + 'dependencies, locked worktrees, links and main repositories with other worktrees block '
      + 'deletion. Warnings require user authorization for the entire expanded scope. '
      + 'A returned token is single-use and bound to this path deletion scope.',
    access: ToolAccess.read,
    inputSchema: z.strictObject({ worktreePath: z.string().min(1) }),
  },

  [GlinkToolName.executeWorktreeDeletion]: {
    description: 'Execute a reviewed path deletion using only the token from '
      + 'plan_worktree_deletion. Requires user authorization for the full scope and risks. '
      + 'Permanently deletes worktrees including local changes, untracked and ignored files; '
      + 'removes affected Glink project/dependency records while retaining the workspaces. '
      + 'Keeps Git branches outside deleted repository data. Revalidates identities, HEADs, '
      + 'references and newly dirty worktrees before deleting; consumes rejected tokens too. '
      + 'Inspect deleted, remaining, failed and recordErrors for partial success. An admitted '
      + 'deletion continues after disconnect. Verify disk/workspace state after interruption '
      + 'and never automatically retry deletion or replay a token.',
    access: ToolAccess.write,
    inputSchema: z.strictObject({ token: identifier }),
  },
} satisfies Record<GlinkToolName, ToolDefinition>;

export type ToolInput<Name extends GlinkToolName> = z.output<
  (typeof workspaceTools)[Name]['inputSchema']
>;

export interface ToolResults {
  [GlinkToolName.listWorkspaces]: {
    workspaces: WorkspaceSummary[];
  };
  [GlinkToolName.findWorkspacesByWorktree]: {
    matches: WorktreeMembership[];
  };
  [GlinkToolName.getWorkspace]: WorkspaceDocument;
  [GlinkToolName.createWorkspace]: WorkspaceDocument;
  [GlinkToolName.removeWorkspace]: {
    workspaceId: string;
    removed: true;
  };
  [GlinkToolName.addProject]: WorkspaceDocument;
  [GlinkToolName.removeProject]: WorkspaceDocument;
  [GlinkToolName.updateProject]: WorkspaceDocument;
  [GlinkToolName.syncWorkspace]: WorkspaceDocument;
  [GlinkToolName.planWorkspaceWorktreeDeletion]: WorkspaceWorktreeDeletionPlan;
  [GlinkToolName.executeWorkspaceWorktreeDeletion]: WorktreeDeletionResult;
  [GlinkToolName.planWorktreeDeletion]: WorktreeDeletionReviewPlan;
  [GlinkToolName.executeWorktreeDeletion]: WorktreeDeletionResult;
}

export interface ToolErrorResponse {
  error: string;
}
