import { once } from 'node:events';
import type { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  Client,
  isInputRequiredResult,
  specTypeSchemas,
  withInputRequired,
  type ClientCapabilities,
  type ElicitRequest,
  type ElicitResult,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  PreflightState,
  WorktreeDeletionState,
  type WorkspaceWorktreeDeletionPlan,
} from '@glink/protocol/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const prefix = join(tmpdir(), 'glink-stdio-');
const selection = { workspaceId: 'workspace', projectIds: ['first', 'second'] };
const pathSelection = { worktreePath: '/temporary/first' };
const deletionActions = [
  {
    name: 'delete_workspace_worktrees',
    planTool: 'plan_workspace_worktree_deletion',
    executeTool: 'execute_workspace_worktree_deletion',
    input: selection,
    changedInput: { ...selection, projectIds: ['other'] },
  },
  {
    name: 'delete_worktree',
    planTool: 'plan_worktree_deletion',
    executeTool: 'execute_worktree_deletion',
    input: pathSelection,
    changedInput: { worktreePath: '/temporary/other' },
  },
];

describe('Glink MCP process with an independently started backend', () => {
  let directory: string;
  let backend: Server;
  let backendUrl: string;
  let port: number;
  let client: Client;
  let transport: StdioClientTransport;
  let requests: string[];
  let inputs: unknown[];
  let review: WorkspaceWorktreeDeletionPlan | undefined;
  let respond: (name: string, response: ServerResponse) => void | Promise<void>;

  async function handleRequest(request: IncomingMessage, response: ServerResponse) {
    const chunks: string[] = [];
    for await (const chunk of request) {
      chunks.push(String(chunk));
    }
    inputs.push(JSON.parse(chunks.join('')));
    const name = request.url?.split('/').at(-1) ?? '';
    requests.push(name);
    if (name === 'plan_workspace_worktree_deletion' || name === 'plan_worktree_deletion') {
      response.writeHead(review ? 200 : 409, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(review
        ? name === 'plan_worktree_deletion'
          ? { token: review.token, candidates: review.candidates }
          : review
        : { error: '删除检查失败。' }));
      return;
    }
    await respond(name, response);
  }

  async function startBackend() {
    backend.listen(port, '127.0.0.1');
    await once(backend, 'listening');
  }

  async function stopBackend() {
    await new Promise<void>((fulfill, reject) => {
      backend.close((error) => {
        if (error) {
          reject(error);
        } else {
          fulfill();
        }
      });
    });
  }

  async function connect(options: {
    modern?: boolean;
    manual?: boolean;
    elicitation?: ClientCapabilities['elicitation'];
    onElicitation?: (request: ElicitRequest) => Promise<ElicitResult>;
  } = {}) {
    transport = new StdioClientTransport({
      command: execPath,
      args: [
        fileURLToPath(new URL('../dist/main.js', import.meta.url)),
        '--backend-url',
        backendUrl,
      ],
      cwd: directory,
      stderr: 'pipe',
    });
    const errors: string[] = [];
    transport.stderr?.on('data', (chunk: Buffer) => errors.push(chunk.toString()));
    client = new Client({ name: 'glink-stdio-test', version: '1.0.0' }, {
      capabilities: options.elicitation ? { elicitation: options.elicitation } : {},
      versionNegotiation: options.modern ? { mode: { pin: '2026-07-28' } } : undefined,
      inputRequired: options.manual ? { autoFulfill: false } : undefined,
    });
    if (options.onElicitation) {
      client.setRequestHandler('elicitation/create', options.onElicitation);
    }
    try {
      await client.connect(transport);
    } catch (error: unknown) {
      throw new Error(errors.join('\n'), { cause: error });
    }
  }

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    requests = [];
    inputs = [];
    review = {
      ...selection,
      token: 'workspace-token',
      candidates: ['first', 'second'].map((name) => ({
        path: name === 'first' ? '/temporary/first' : '/temporary/first/second',
        projectNames: [name],
        worktrees: [{
          path: name === 'first' ? '/temporary/first' : '/temporary/first/second',
          state: WorktreeDeletionState.checkout,
          main: false,
          mainWorktreePath: '/temporary/main',
          head: 'a'.repeat(40),
          survivingRefs: ['refs/heads/main'],
          detached: true,
          changes: false,
        }],
        references: [],
        checks: {
          references: { state: PreflightState.ok, detail: '无其它工作区引用。' },
          changes: { state: PreflightState.ok, detail: '无本地修改。' },
          merge: { state: PreflightState.note, detail: '已被 main 包含；未设置基线引用。' },
        },
      })),
    };
    respond = (_name, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ workspaces: [] }));
    };
    backend = createServer((request, response) => {
      handleRequest(request, response).catch((error: unknown) => {
        response.destroy(error instanceof Error ? error : new Error(String(error)));
      });
    });
    backend.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    const address = backend.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address');
    }
    port = address.port;
    backendUrl = `http://127.0.0.1:${port}`;
    await stopBackend();
  });

  afterEach(async () => {
    await client?.close();
    if (backend.listening) {
      await stopBackend();
    }
    if (!directory.startsWith(prefix)) {
      throw new Error('Unexpected fixture directory');
    }
    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  it('lists tools offline and recovers after backend startup and restart', async () => {
    /// @case MCP starts first; the backend starts later and restarts once more.
    /// @expect Keep both public deletion actions available without exposing execution tokens.
    await connect();
    const processId = transport.pid;
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'add_project',
      'create_workspace',
      'delete_workspace_worktrees',
      'delete_worktree',
      'find_workspaces_by_worktree',
      'get_workspace',
      'list_workspaces',
      'remove_project',
      'remove_workspace',
      'sync_workspace',
      'update_project',
    ]);
    expect(tools.filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name).sort()).toEqual([
      'find_workspaces_by_worktree',
      'get_workspace',
      'list_workspaces',
    ]);
    expect((await client.callTool({ name: 'list_workspaces', arguments: {} })).isError).toBe(true);
    await startBackend();
    expect((await client.callTool({ name: 'list_workspaces', arguments: {} })).structuredContent)
      .toEqual({ workspaces: [] });
    await stopBackend();
    expect((await client.callTool({ name: 'list_workspaces', arguments: {} })).isError).toBe(true);
    await startBackend();
    expect((await client.callTool({ name: 'list_workspaces', arguments: {} })).structuredContent)
      .toEqual({ workspaces: [] });
    expect(transport.pid).toBe(processId);
    expect(requests).toEqual(['list_workspaces', 'list_workspaces']);
  });

  it('queries worktree membership without selecting a workspace for the caller', async () => {
    /// @case The same worktree is registered in multiple workspaces.
    /// @expect Forward the path once and preserve all matches without additional requests.
    const matches = ['first', 'second'].map((id) => ({
      workspaceId: id,
      workspaceName: id,
      projectId: `${id}-project`,
      projectName: 'project',
      worktreePath: pathSelection.worktreePath,
    }));
    respond = (_name, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ matches }));
    };
    await startBackend();
    await connect();
    const name = 'find_workspaces_by_worktree';
    const result = await client.callTool({ name, arguments: pathSelection });
    expect(result.structuredContent).toEqual({ matches });
    expect(inputs).toEqual([pathSelection]);
    expect(requests).toEqual([name]);
  });

  it('deletes an unmanaged worktree by path without accepting confirmation bypasses', async () => {
    /// @case A caller supplies only an absolute worktree path, without Glink workspace IDs.
    /// @expect Preflight and execute once internally; reject extra force/confirm/token fields.
    const result = { deleted: ['/temporary/first'], remaining: [], recordErrors: [] };
    respond = (_name, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(result));
    };
    await connect();
    const tool = (await client.listTools()).tools.find((entry) => entry.name === 'delete_worktree');
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
    await startBackend();
    const path = { worktreePath: '/temporary/first' };
    for (const args of [
      {},
      { ...path, force: true },
      { ...path, confirm: true },
      { ...path, token: 'supplied-token' },
      { ...path, workspaceId: 'workspace' },
    ]) {
      expect((await client.callTool({ name: 'delete_worktree', arguments: args })).isError)
        .toBe(true);
    }
    expect(requests).toEqual([]);
    const executed = await client.callTool({ name: 'delete_worktree', arguments: path });
    expect(executed.isError).not.toBe(true);
    expect(executed.structuredContent).toEqual(result);
    expect(requests).toEqual(['plan_worktree_deletion', 'execute_worktree_deletion']);
    expect(inputs).toEqual([path, { token: 'workspace-token' }]);
  });

  it('deletes an explicit scope and returns partial results without replay', async () => {
    /// @case A caller supplies workspace/project IDs; the reviewed scope has notes but no warnings.
    /// @expect Reject missing scope, empty selection and public token/confirm flags before HTTP;
    /// otherwise preflight and execute once internally, without asking for note-level findings.
    const result = {
      deleted: ['/temporary/first'],
      remaining: ['/temporary/first/second'],
      failed: { path: '/temporary/first/second', error: 'File is busy' },
      recordErrors: [{ workspaceId: 'workspace', error: 'Workspace file is busy' }],
    };
    respond = (_name, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(result));
    };
    await connect();
    const tool = (await client.listTools()).tools
      .find((tool) => tool.name === 'delete_workspace_worktrees')!;
    expect(tool.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
    await startBackend();
    for (const args of [
      { workspaceId: 'workspace' },
      { workspaceId: 'workspace', projectIds: [] },
      { token: 'model-supplied-token' },
      { ...selection, confirm: true },
    ]) {
      const invalid = await client.callTool({ name: 'delete_workspace_worktrees',
        arguments: args });
      expect(invalid.isError).toBe(true);
    }
    expect(requests).toEqual([]);
    const executed = await client.callTool({ name: 'delete_workspace_worktrees',
      arguments: selection });
    expect(executed.isError).not.toBe(true);
    expect(executed.structuredContent).toEqual(result);
    expect(JSON.stringify(executed)).not.toContain('workspace-token');
    expect(requests).toEqual([
      'plan_workspace_worktree_deletion',
      'execute_workspace_worktree_deletion',
    ]);
    expect(inputs).toEqual([selection, { token: 'workspace-token' }]);
  });

  describe.each(deletionActions)('$name', ({
    name,
    planTool,
    executeTool,
    input,
    changedInput,
  }) => {
    it.each([false, true])('waits for warning elicitation: modern %s', async (modern) => {
      /// @case A single deletion call finds a dirty worktree and a clean nested scope.
      /// @expect Both MCP eras show the full scope and warning; no mutation precedes checked
      /// acceptance, and the same internal plan is reused across confirmation rounds.
      review!.candidates[0].checks.changes = { state: PreflightState.warn, detail: '有未提交修改。' };
      const answer = Promise.withResolvers<ElicitResult>();
      const messages: string[] = [];
      respond = (_name, response) => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          deleted: ['/temporary/first'],
          remaining: [],
          recordErrors: [],
        }));
      };
      await startBackend();
      await connect({
        modern,
        elicitation: modern ? { form: {} } : {},
        onElicitation: (request) => {
          messages.push(request.params.message);
          expect(JSON.stringify(request.params)).not.toContain('workspace-token');
          return answer.promise;
        },
      });
      const pending = client.callTool({ name, arguments: input });
      try {
        await expect.poll(() => messages.length).toBe(1);
        expect(messages[0]).toContain('/temporary/first');
        expect(messages[0]).toContain('/temporary/first/second');
        expect(messages[0]).toContain('有未提交修改');
        expect(requests).toEqual([planTool]);
        answer.resolve({ action: 'accept', content: { confirm: true } });
        const result = await pending;
        expect(result.isError).not.toBe(true);
        expect(requests).toEqual([planTool, executeTool]);
        expect(inputs.at(-1)).toEqual({ token: 'workspace-token' });
      } finally {
        answer.resolve({ action: 'cancel' });
        await pending;
      }
    }, 10000);

    it.each([
      { action: 'decline' as const },
      { action: 'cancel' as const },
      { action: 'accept' as const, content: { confirm: false } },
    ])('does not execute after elicitation returns $action $content', async (answer) => {
      /// @case The user declines, dismisses or submits an unchecked confirmation form.
      /// @expect Stop after one question without a deletion request or re-running preflight.
      review!.candidates[0].checks.changes = { state: PreflightState.warn, detail: '有未提交修改。' };
      let questions = 0;
      await startBackend();
      await connect({
        modern: true,
        elicitation: { form: {} },
        onElicitation: () => {
          questions++;
          return Promise.resolve(answer);
        },
      });
      const result = await client.callTool({ name, arguments: input });
      expect(result.isError).toBe(true);
      expect(questions).toBe(1);
      expect(requests).toEqual([planTool]);
    });

    it.each(['scope', 'tool', 'replay'])('binds confirmation and consumes it once: %s',
      async (change) => {
        /// @case A client resumes confirmation with changed scope, a different deletion tool,
        /// or replays the original scope after accepting it.
        /// @expect Refuse scope/tool changes and replay without inspecting or executing again.
        review!.candidates[0].checks.changes = { state: PreflightState.warn, detail: '有未提交修改。' };
        await startBackend();
        await connect({ modern: true, manual: true, elicitation: { form: {} } });
        const schema = withInputRequired(specTypeSchemas.CallToolResult);
        const first = await client.request({ method: 'tools/call',
          params: {
            name,
            arguments: input,
          } }, schema, { allowInputRequired: true });
        if (!isInputRequiredResult(first)) {
          throw new Error('Expected an interactive confirmation request.');
        }
        const key = Object.keys(first.inputRequests!)[0];
        const other = deletionActions.find((action) => action.name !== name)!;
        const retry = {
          method: 'tools/call' as const,
          params: {
            name: change === 'tool' ? other.name : name,
            arguments: change === 'tool' ? other.input : change === 'scope' ? changedInput : input,
            requestState: first.requestState,
            inputResponses: { [key]: { action: 'accept', content: { confirm: true } } },
          },
        };
        const resumed = await client.request(retry, schema, { allowInputRequired: true });
        expect('isError' in resumed ? resumed.isError : false).toBe(change !== 'replay');
        expect(requests).toEqual(change !== 'replay' ? [planTool] : [planTool, executeTool]);
        await expect(client.request(retry, schema, { allowInputRequired: true })).rejects.toThrow();
        expect(requests.filter((request) => request === executeTool))
          .toHaveLength(change !== 'replay' ? 0 : 1);
      },
    );

    it.each([undefined, { url: {} }])('refuses warnings without form elicitation: %j',
      async (elicitation) => {
        /// @case A caller cannot present confirmation forms and the selected scope has warnings.
        /// @expect Ask the user to handle deletion themselves and never mutate anything.
        review!.candidates[0].checks.changes = { state: PreflightState.warn, detail: '有未提交修改。' };
        await startBackend();
        await connect({ elicitation });
        const result = await client.callTool({ name, arguments: input });
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([
          expect.objectContaining({ text: expect.stringContaining('用户自行处理') }),
        ]);
        expect(requests).toEqual([planTool]);
      },
    );

    it('returns blocking checks without asking for confirmation or deleting', async () => {
      /// @case Backend preflight returns an error-level check and no executable token.
      /// @expect Preserve the full diagnosis for the caller; confirmation cannot override it.
      delete review!.token;
      review!.candidates[0].checks.references = { state: PreflightState.error, detail: '其它工作区引用。' };
      let questions = 0;
      await startBackend();
      await connect({
        elicitation: { form: {} },
        onElicitation: () => {
          questions++;
          return Promise.resolve({ action: 'accept', content: { confirm: true } });
        },
      });
      const result = await client.callTool({ name, arguments: input });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual(name === 'delete_worktree'
        ? { candidates: review!.candidates }
        : review);
      expect(questions).toBe(0);
      expect(requests).toEqual([planTool]);
    });

    it.each(['connection lost', 'response lost'])(
      'reports unknown deletion on %s and never retries the mutation', async (failure) => {
        /// @case The backend admits deletion, then disconnects before or during its response.
        /// @expect Explain the unknown outcome and require state inspection without replaying.
        respond = (_name, response) => {
          if (failure === 'response lost') {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end('{"deleted":[');
          } else {
            response.destroy();
          }
        };
        await startBackend();
        await connect();
        const result = await client.callTool({ name, arguments: input });
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([
          expect.objectContaining({ text: expect.stringContaining('删除结果未知') }),
        ]);
        expect(result.content).toEqual([
          expect.objectContaining({ text: expect.stringContaining('请勿自动重试') }),
        ]);
        expect(requests).toEqual([planTool, executeTool]);
      },
    );
  });

  it('keeps domain failures distinct and rejects invalid input without replay', async () => {
    /// @case A backend rejects a mutation; another request has invalid tool arguments.
    /// @expect Return the domain message, never retry writes and reject invalid input locally.
    respond = (name, response) => {
      if (name === 'remove_workspace') {
        response.writeHead(409, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'Workspace changed' }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ workspaces: [] }));
    };
    await startBackend();
    await connect();
    const failed = await client.callTool({ name: 'remove_workspace',
      arguments: { workspaceId: 'workspace' } });
    expect(failed.isError).toBe(true);
    expect(failed.content).toEqual([{ type: 'text', text: 'Workspace changed' }]);
    const invalid = await client.callTool({ name: 'update_project',
      arguments: { workspaceId: 'workspace', projectId: 'project', changes: {} } });
    expect(invalid.isError).toBe(true);
    expect(requests).toEqual(['remove_workspace']);
    expect((await client.callTool({ name: 'list_workspaces', arguments: {} })).structuredContent)
      .toEqual({ workspaces: [] });
  });

  it.each(['create_workspace', 'delete_workspace_worktrees', 'delete_worktree'])(
    'cancels %s while admitted writes settle once', async (writeTool) => {
      /// @case A write reaches the backend, then its caller cancels before the response arrives.
      /// @expect The caller exits, the admitted write finishes once and other tools still work.
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let writes = 0;
      const backendWrite = writeTool === 'delete_workspace_worktrees'
        ? 'execute_workspace_worktree_deletion'
        : writeTool === 'delete_worktree' ? 'execute_worktree_deletion' : writeTool;
      respond = async (name, response) => {
        if (name === backendWrite) {
          entered.resolve();
          await release.promise;
          writes++;
        }
        if (!response.destroyed) {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ workspaces: [] }));
        }
      };
      await startBackend();
      await connect();
      const cancellation = new AbortController();
      const pending = client.callTool({ name: writeTool,
        arguments: writeTool === 'create_workspace'
          ? { name: 'Pending', worktreePaths: [] }
          : writeTool === 'delete_worktree' ? pathSelection : selection },
      { signal: cancellation.signal });
      try {
        await entered.promise;
        cancellation.abort();
        await expect(pending).rejects.toThrow();
        const read = await client.callTool({ name: 'list_workspaces', arguments: {} });
        expect(read.structuredContent).toEqual({ workspaces: [] });
      } finally {
        release.resolve();
      }
      await expect.poll(() => writes).toBe(1);
      expect(requests).toEqual(writeTool === 'create_workspace'
        ? [writeTool, 'list_workspaces']
        : [writeTool === 'delete_worktree'
          ? 'plan_worktree_deletion'
          : 'plan_workspace_worktree_deletion',
        backendWrite,
        'list_workspaces']);
    },
  );
});
