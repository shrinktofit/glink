import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import type { GitOperationEvent, GitOperationMessageInput } from '@glink/protocol/git';

const editors = new Map<string, (reply: { message?: string; cancel: boolean }) => void>();

export function submitGitEditorMessage(input: GitOperationMessageInput) {
  const editor = editors.get(input.id);
  if (!editor) {
    throw new Error('提交说明编辑会话已结束，请刷新操作状态。');
  }
  editor(input);
}

export async function runWithGitEditor<T>(
  send: (event: GitOperationEvent) => void,
  signal: AbortSignal,
  action: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const id = randomUUID();
  const pipe = process.platform === 'win32'
    ? `\\\\.\\pipe\\glink-git-editor-${id}`
    : join(tmpdir(), `glink-git-editor-${id}.sock`);
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    const onData = (chunk: string) => {
      buffer += chunk;
      if (!buffer.includes('\n')) {
        return;
      }
      socket.removeListener('data', onData);
      let request: { message: string };
      try {
        request = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))) as { message: string };
        if (typeof request.message !== 'string') {
          throw new TypeError('Invalid Git editor message.');
        }
      } catch (error) {
        socket.end(JSON.stringify({ error: String(error) }) + '\n');
        return;
      }
      const editId = randomUUID();
      const reply = Promise.withResolvers<{ message?: string; cancel: boolean }>();
      editors.set(editId, reply.resolve);
      const cancel = () => reply.resolve({ cancel: true });
      signal.addEventListener('abort', cancel, { once: true });
      socket.once('close', cancel);
      if (signal.aborted) {
        cancel();
      } else {
        send({ edit: { id: editId, message: request.message } });
      }
      void reply.promise.then((value) => {
        socket.end(JSON.stringify(value) + '\n');
      }).finally(() => {
        editors.delete(editId);
        signal.removeEventListener('abort', cancel);
        socket.removeListener('close', cancel);
      });
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  });
  server.listen(pipe);
  await once(server, 'listening');
  const script = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
    ? './operation-editor.ts'
    : './operation-editor.js', import.meta.url));
  const quote = (path: string) => '\'' + (process.platform === 'win32'
    ? path.replaceAll('\\', '/')
    : path).replaceAll('\'', '\'\\\'\'') + '\'';
  try {
    return await action({
      GIT_EDITOR: `${quote(process.execPath)} ${quote(script)}`,
      GLINK_GIT_EDITOR_PIPE: pipe,
      ELECTRON_RUN_AS_NODE: '1',
    });
  } finally {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
  }
}
