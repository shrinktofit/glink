import { McpServer } from '@modelcontextprotocol/server';
import {
  GlinkToolName,
  ToolAccess,
  toolsPath,
  workspaceTools,
  type ToolDefinition,
  type ToolErrorResponse,
  type ToolResults,
} from '@glink/protocol/tools';
import { WorktreeDeletion } from './worktree-deletion.ts';

/** Registers the local tool catalog without contacting or starting the backend. */
export function createGlinkMcpServer(backendUrl: URL) {
  const deletion = new WorktreeDeletion(backendUrl);
  const server = new McpServer(
    {
      name: 'glink',
      version: '0.0.0',
    },
    {
      instructions: 'Glink tools remain available while its backend is offline. '
        + 'If a tool reports a connection failure, ask the user to start Glink. '
        + 'After an interrupted write, read the workspace before deciding whether to repeat it. '
        + 'For worktree deletion, also verify disk state; do not automatically retry deletion. '
        + 'Warning-bearing deletions require the user to confirm through form elicitation. '
        + 'If confirmation is unsupported, ask the user to handle the deletion themselves. '
        + 'Do not automatically retry when the user declines or cancels confirmation.',
      requestState: { verify: (state) => Promise.resolve(deletion.getPending(state)) },
    },
  );

  server.registerTool('delete_workspace_worktrees', {
    description: 'Permanently delete selected worktrees from a workspace. Requires workspaceId '
      + 'and a non-empty projectIds array, even when selecting all projects. Internally preflights '
      + 'the entire expanded scope, including nested worktrees and submodules. Errors block '
      + 'deletion; warnings require user confirmation through MCP form elicitation. '
      + 'If confirmation '
      + 'is unsupported, ask the user to handle deletion themselves. Decline or cancellation stops '
      + 'the operation. Revalidates before deleting, removes corresponding project/dependency '
      + 'records and keeps the workspace itself. '
      + 'Inspect deleted, remaining, failed and recordErrors '
      + 'for partial success. An admitted deletion continues if the caller disconnects. After '
      + 'interruption, read the workspace and verify disk state; do not automatically retry.',
    inputSchema: workspaceTools[GlinkToolName.planWorkspaceWorktreeDeletion].inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, (input, context) => deletion.delete(input, context, server.server.getClientCapabilities()));

  server.registerTool('delete_worktree', {
    description: 'Permanently delete a Git worktree by its absolute root worktreePath, including '
      + 'worktrees not registered in Glink. Does not require workspace IDs or register the path. '
      + 'Internally preflights the entire expanded scope, including nested registered worktrees '
      + 'and submodules. Ordinary directories, links, locked worktrees, main repositories with '
      + 'other worktrees and dependencies from outside the scope block deletion. '
      + 'Local changes, unretained commits, repository data loss and affected Glink records '
      + 'require user confirmation through MCP form elicitation. The entire directory, including '
      + 'untracked and ignored files, is deleted. If forms are unsupported, ask the user to handle '
      + 'deletion themselves. Decline or cancellation stops the operation. Revalidates before '
      + 'deleting; removes affected project/dependency records, keeps Glink workspaces and Git '
      + 'branches outside deleted repository data. Inspect deleted, remaining, failed and '
      + 'recordErrors for partial success. An admitted deletion continues after disconnect; '
      + 'verify disk and workspace state after interruption and never automatically retry.',
    inputSchema: workspaceTools[GlinkToolName.planWorktreeDeletion].inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, (input, context) => deletion.delete(input, context, server.server.getClientCapabilities()));

  for (const [name, definition] of Object.entries<ToolDefinition>(workspaceTools)) {
    if (name === GlinkToolName.planWorkspaceWorktreeDeletion
      || name === GlinkToolName.executeWorkspaceWorktreeDeletion
      || name === GlinkToolName.planWorktreeDeletion
      || name === GlinkToolName.executeWorktreeDeletion) {
      continue;
    }
    const endpoint = new URL(`${toolsPath}/${name}`, backendUrl);
    server.registerTool(
      name,
      {
        description: definition.description,
        inputSchema: definition.inputSchema,
        annotations: {
          readOnlyHint: definition.access === ToolAccess.read,
          destructiveHint: name === GlinkToolName.removeWorkspace
            || name === GlinkToolName.removeProject,
          openWorldHint: false,
        },
      },
      async (input, context) => {
        try {
          let response: Response;
          try {
            response = await fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(input),
              signal: context.mcpReq.signal,
              redirect: 'error',
            });
          } catch (error: unknown) {
            context.mcpReq.signal.throwIfAborted();
            throw new Error(
              `无法请求 Glink 后端（${backendUrl.origin}）。请先启动后端，然后重试此工具。`
              + ` ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          if (!response.ok) {
            const failure = await response.json() as ToolErrorResponse;
            throw new Error(failure.error);
          }
          const output = await response.json() as ToolResults[GlinkToolName];
          return {
            content: [{ type: 'text', text: JSON.stringify(output) }],
            structuredContent: output,
          };
        } catch (error: unknown) {
          return {
            isError: true,
            content: [{ type: 'text',
              text: error instanceof Error ? error.message : String(error) }],
          };
        }
      },
    );
  }
  return server;
}
