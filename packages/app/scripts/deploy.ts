import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { appDirectory, stagingDirectory, workspaceDirectory } from './deploy-paths.ts';

async function main(): Promise<void> {
  await mkdir(dirname(stagingDirectory), { recursive: true });
  await rm(stagingDirectory, { recursive: true, force: true });

  const args = [
    '--config.node-linker=hoisted',
    '--config.inject-workspace-packages=true',
    '--config.hoist-workspace-packages=false',
    // Frontend-only patches do not belong to the production dependency graph.
    '--config.allow-unused-patches=true',
    '--filter',
    '@glink/app',
    '--prod',
    'deploy',
    '--legacy',
    stagingDirectory,
  ];
  const windows = process.platform === 'win32';
  // Windows invokes the pnpm.cmd shim through cmd; quote every argument separately.
  const command = windows
    ? `pnpm.cmd ${args.map((argument) => `"${argument.replaceAll('"', '""')}"`).join(' ')}`
    : 'pnpm';

  console.log(`[deploy] Preparing ${stagingDirectory}`);
  await new Promise<void>((fulfill, reject) => {
    const child = spawn(command, windows ? [] : args, {
      cwd: workspaceDirectory,
      stdio: 'inherit',
      shell: windows,
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) {
        fulfill();
      } else {
        reject(new Error(`pnpm deploy failed: ${signal ?? code}`));
      }
    });
  });

  const manifestFile = join(stagingDirectory, 'package.json');
  const electronPackageFile = createRequire(join(appDirectory, 'package.json'))
    .resolve('electron/package.json');
  const [manifest, template, electron] = await Promise.all([
    readFile(manifestFile, 'utf8').then((text) => JSON.parse(text) as Record<string, unknown>),
    readFile(join(appDirectory, 'deploy-template/package.json.tpl'), 'utf8')
      .then((text) => JSON.parse(text) as Record<string, unknown>),
    readFile(electronPackageFile, 'utf8')
      .then((text) => JSON.parse(text) as { version: string }),
  ]);
  for (const field of ['devDependencies', 'scripts', 'files']) {
    delete manifest[field];
  }
  const releaseManifest = {
    ...manifest,
    ...template,
    // Forge reads this exact version from the manifest; Electron is not installed in staging.
    devDependencies: { electron: electron.version },
  };
  await writeFile(manifestFile, JSON.stringify(releaseManifest, undefined, 2) + '\n');
  console.log(`[deploy] Application ready at ${stagingDirectory}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
