import {
  GlinkToolName,
  workspaceTools,
  type ToolInput,
  type ToolResults,
} from '@glink/protocol/tools';
import type { WorkspaceStore } from '../workspace/workspace-store.ts';
import type { WorktreeDeletionService } from '../workspace/worktree-deletion-service.ts';
import { WorkspaceError } from '../workspace/workspace-error.ts';

function parseToolInput<Name extends GlinkToolName>(
  name: Name,
  input: unknown,
): ToolInput<Name> {
  const parsed = workspaceTools[name].inputSchema.safeParse(input);

  if (!parsed.success) {
    throw new WorkspaceError(parsed.error.message);
  }

  return parsed.data as ToolInput<Name>;
}

/** Executes workspace operations inside the backend's existing store and write queue. */
export async function executeWorkspaceTool(
  context: {
    store: WorkspaceStore;
    deletion: WorktreeDeletionService;
    signal: AbortSignal;
  },
  name: string,
  input: unknown,
): Promise<ToolResults[GlinkToolName]> {
  const { store, deletion, signal } = context;
  if (!Object.hasOwn(workspaceTools, name)) {
    throw new WorkspaceError('Tool not found.', 404);
  }

  const toolName = name as GlinkToolName;

  switch (toolName) {
  case GlinkToolName.listWorkspaces: {
    parseToolInput(toolName, input);
    const catalog = await store.catalog();

    return {
      workspaces: catalog.workspaces,
    };
  }

  case GlinkToolName.findWorkspacesByWorktree: {
    const args = parseToolInput(toolName, input);
    return { matches: await store.findWorkspacesByWorktree(args.worktreePath, signal) };
  }

  case GlinkToolName.getWorkspace: {
    const args = parseToolInput(toolName, input);
    return store.get(args.workspaceId);
  }

  case GlinkToolName.createWorkspace: {
    const args = parseToolInput(toolName, input);
    return store.create(args);
  }

  case GlinkToolName.removeWorkspace: {
    const args = parseToolInput(toolName, input);
    await store.remove(args.workspaceId);

    return {
      workspaceId: args.workspaceId,
      removed: true,
    };
  }

  case GlinkToolName.addProject: {
    const args = parseToolInput(toolName, input);

    return store.addProject(
      args.workspaceId,
      args.worktreePath,
      args.parentId,
    );
  }

  case GlinkToolName.removeProject: {
    const args = parseToolInput(toolName, input);
    return store.removeProject(args.workspaceId, args.projectId);
  }

  case GlinkToolName.updateProject: {
    const args = parseToolInput(toolName, input);

    return store.patchProject(
      args.workspaceId,
      args.projectId,
      args.changes,
    );
  }

  case GlinkToolName.syncWorkspace: {
    const args = parseToolInput(toolName, input);
    return store.synchronize(args.workspaceId);
  }

  case GlinkToolName.planWorkspaceWorktreeDeletion: {
    const args = parseToolInput(toolName, input);
    return deletion.planWorkspaceDeletion(args.workspaceId, args.projectIds, signal);
  }

  case GlinkToolName.executeWorkspaceWorktreeDeletion: {
    const args = parseToolInput(toolName, input);
    return deletion.deleteWorkspaceWorktrees(args.token);
  }

  case GlinkToolName.planWorktreeDeletion: {
    const args = parseToolInput(toolName, input);
    return deletion.planWorktreeDeletion(args.worktreePath, signal);
  }

  case GlinkToolName.executeWorktreeDeletion: {
    const args = parseToolInput(toolName, input);
    return deletion.deleteWorktreeByPath(args.token);
  }
  }
}
