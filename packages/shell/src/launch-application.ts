import { spawn } from 'node:child_process';
import { once } from 'node:events';
import process from 'node:process';

export async function launchApplication(command: string, args: readonly string[]) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VSCODE_DEV;
  const child = spawn(command, args, { detached: true, stdio: 'ignore', env });
  await once(child, 'spawn');
  child.unref();
}
