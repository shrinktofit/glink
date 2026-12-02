import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import process from 'node:process';

const pipe = process.env.GLINK_GIT_EDITOR_PIPE;
const path = process.argv[2];
if (!pipe || !path) {
  throw new Error('Missing Git editor session.');
}
const socket = createConnection(pipe);
await once(socket, 'connect');
socket.setEncoding('utf8');
socket.write(JSON.stringify({ message: await readFile(path, 'utf8') }) + '\n');
let buffer = '';
let replied = false;
try {
  for await (const chunk of socket) {
    buffer += String(chunk);
    if (!buffer.includes('\n')) {
      continue;
    }
    const reply = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))) as {
      message?: string;
      cancel?: boolean;
      error?: string;
    };
    replied = true;
    if (reply.cancel || reply.error) {
      process.stderr.write(reply.error ?? 'Commit message editing cancelled.\n');
      process.exitCode = 1;
    } else if (reply.message !== undefined) {
      await writeFile(path, reply.message, 'utf8');
    } else {
      throw new Error('Git editor session returned no message.');
    }
    break;
  }
  if (!replied) {
    throw new Error('Git editor session closed without a response.');
  }
} finally {
  socket.destroy();
}
