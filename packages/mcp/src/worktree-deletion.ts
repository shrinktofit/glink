import { randomUUID } from 'node:crypto';
import {
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  inputResponse,
  type CallToolResult,
  type ClientCapabilities,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server';
import {
  PreflightState,
  type WorktreeDeletionReviewPlan,
  type WorktreeDeletionResult,
} from '@glink/protocol/git';
import {
  GlinkToolName,
  toolsPath,
  type ToolErrorResponse,
  type ToolInput,
} from '@glink/protocol/tools';

interface PendingDeletion {
  id: string;
  selection: string;
  review: WorktreeDeletionReviewPlan;
}

export class WorktreeDeletion {
  constructor(backendUrl: URL) {
    this._backendUrl = backendUrl;
  }

  getPending(state: string) {
    const pending = this._pending.get(state);
    if (!pending) {
      throw new Error('删除确认已失效，请重新发起删除。');
    }
    return pending;
  }

  async delete(
    input: ToolInput<
      GlinkToolName.planWorkspaceWorktreeDeletion | GlinkToolName.planWorktreeDeletion
    >,
    context: ServerContext,
    clientCapabilities?: ClientCapabilities,
  ): Promise<CallToolResult | InputRequiredResult> {
    const signal = context.mcpReq.signal;
    try {
      const workspace = 'workspaceId' in input;
      const planTool = workspace
        ? GlinkToolName.planWorkspaceWorktreeDeletion
        : GlinkToolName.planWorktreeDeletion;
      const selection = JSON.stringify(workspace
        ? [planTool, input.workspaceId, [...new Set(input.projectIds)].sort()]
        : [planTool, input.worktreePath]);
      const pending = context.mcpReq.requestState<PendingDeletion>();
      if (pending && pending.selection !== selection) {
        this._pending.delete(pending.id);
        throw new Error('删除范围与用户确认的范围不一致，未执行删除。');
      }
      const review = pending?.review ?? await this._inspect(planTool, input, signal);
      const token = review.token;
      if (!token) {
        return {
          isError: true,
          content: [{ type: 'text', text: `删除检查未通过，未执行删除。\n${JSON.stringify(review)}` }],
          structuredContent: review,
        };
      }
      const warnings = review.candidates.flatMap((candidate) =>
        Object.values(candidate.checks).filter((check) => check.state === PreflightState.warn)
          .map((check) => `${candidate.projectNames.join(' / ')}：${check.detail}`));
      if (warnings.length) {
        const envelope: {
          [CLIENT_CAPABILITIES_META_KEY]?: ClientCapabilities;
        } | undefined = context.mcpReq.envelope;
        const elicitation = (envelope?.[CLIENT_CAPABILITIES_META_KEY]
          ?? clientCapabilities)?.elicitation;
        if (!elicitation || (!elicitation.form && Object.keys(elicitation).length > 0)) {
          throw new Error('当前 MCP 客户端不支持表单确认。未执行删除，请用户自行处理。');
        }
        const id = pending?.id ?? randomUUID();
        const answer = inputResponse(context.mcpReq.inputResponses, id);
        if (answer.kind === 'missing') {
          if (!pending) {
            if (this._pending.size >= 100) {
              this._pending.delete(this._pending.keys().next().value!);
            }
            this._pending.set(id, { id, selection, review });
          }
          const scope = review.candidates.map((candidate) =>
            `- ${candidate.projectNames.join(' / ')}（${candidate.path}）`).join('\n');
          return inputRequired({
            requestState: id,
            inputRequests: {
              [id]: inputRequired.elicit({
                message: `即将永久删除以下工作树：\n${scope}\n\n检查发现以下警告：\n`
                  + warnings.map((warning) => `- ${warning}`).join('\n')
                  + '\n\n未提交修改、未跟踪文件和被忽略文件都会被删除。'
                  + '对应项目及依赖记录会被移除，工作区本身保留。',
                requestedSchema: {
                  type: 'object',
                  properties: {
                    confirm: {
                      type: 'boolean',
                      title: '我已了解上述警告，确认永久删除',
                      default: false,
                    },
                  },
                  required: ['confirm'],
                },
              }),
            },
          });
        }
        this._pending.delete(id);
        if (answer.kind !== 'elicit') {
          throw new Error('未收到有效的用户确认，未执行删除。');
        }
        if (answer.action === 'decline') {
          throw new Error('用户已拒绝删除，未执行删除。请勿自动重试。');
        }
        if (answer.action === 'cancel') {
          throw new Error('用户已取消确认，未执行删除。请勿自动重试。');
        }
        if (answer.content?.confirm !== true) {
          throw new Error('用户未勾选确认，未执行删除。请勿自动重试。');
        }
      }
      signal.throwIfAborted();
      const result = await this._remove(workspace
        ? GlinkToolName.executeWorkspaceWorktreeDeletion
        : GlinkToolName.executeWorktreeDeletion, token, signal);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error: unknown) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
      };
    }
  }

  private readonly _backendUrl: URL;
  private readonly _pending = new Map<string, PendingDeletion>();

  private async _inspect(
    name: GlinkToolName.planWorkspaceWorktreeDeletion | GlinkToolName.planWorktreeDeletion,
    input: ToolInput<typeof name>, signal: AbortSignal,
  ) {
    const response = await fetch(
      new URL(`${toolsPath}/${name}`, this._backendUrl),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal,
        redirect: 'error',
      },
    ).catch((cause: unknown) => {
      signal.throwIfAborted();
      throw new Error(`无法请求 Glink 后端预检，未执行删除。${String(cause)}`, { cause });
    });
    if (!response.ok) {
      const failure = await response.json() as ToolErrorResponse;
      throw new Error(failure.error);
    }
    return await response.json() as WorktreeDeletionReviewPlan;
  }

  private async _remove(
    name: GlinkToolName.executeWorkspaceWorktreeDeletion | GlinkToolName.executeWorktreeDeletion,
    token: string, signal: AbortSignal,
  ) {
    const interrupted = '工作树删除结果未知。请先读取工作区并核实磁盘状态，请勿自动重试删除。';
    const response = await fetch(
      new URL(`${toolsPath}/${name}`, this._backendUrl),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal,
        redirect: 'error',
      },
    ).catch((cause: unknown) => {
      signal.throwIfAborted();
      throw new Error(`${interrupted} ${String(cause)}`, { cause });
    });
    if (!response.ok) {
      const failure = await response.json() as ToolErrorResponse;
      throw new Error(failure.error);
    }
    return await response.json().catch((cause: unknown) => {
      throw new Error(interrupted, { cause });
    }) as WorktreeDeletionResult;
  }
}
