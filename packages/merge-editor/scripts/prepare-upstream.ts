import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const workspace = resolve(packageRoot, '../..');
const upstream = join(workspace, 'vendor/vscode');
const target = join(packageRoot, '.generated/vscode');
const monaco = JSON.parse(await readFile(
  join(packageRoot, 'node_modules/monaco-editor/package.json'), 'utf8',
)) as {
  vscodeRef: string;
};
const { stdout } = await execute('git', [
  '-C',
  upstream,
  'rev-parse',
  'HEAD',
], { windowsHide: true });
if (stdout.trim() !== monaco.vscodeRef) {
  throw new Error('The VS Code submodule must match monaco-editor.vscodeRef.');
}
if (relative(packageRoot, target).replaceAll('\\', '/') !== '.generated/vscode') {
  throw new Error('Unexpected generated source directory.');
}
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await writeFile(join(target, 'tsconfig.json'), JSON.stringify({
  compilerOptions: { experimentalDecorators: true },
}));
for (const path of [
  'src/vs/base',
  'src/vs/editor',
  'src/vs/platform',
  'src/vs/nls.ts',
  'src/vs/workbench/common/editor/editorModel.ts',
  'src/vs/workbench/contrib/mergeEditor',
  'LICENSE.txt',
]) {
  await cp(join(upstream, path), join(target, path), { recursive: true, force: true });
}
await execute('git', [
  'apply',
  '--directory=packages/merge-editor/.generated/vscode',
  join(packageRoot, 'patches/standalone.patch'),
], { cwd: workspace, windowsHide: true });
await mkdir(join(packageRoot, 'lib'), { recursive: true });
await copyFile(join(upstream, 'LICENSE.txt'), join(packageRoot, 'lib/LICENSE.vscode.txt'));
