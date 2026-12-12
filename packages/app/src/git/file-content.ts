// Electron interprets .asar path segments as archives; Git files need physical bytes instead.
import originalFs from 'original-fs';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { HTTPException } from 'hono/http-exception';
import {
  GitImageMediaType,
  gitImagePath,
  type FileDiffResponse,
  type GitImageResource,
} from '@glink/protocol/git';
import { runGit } from './run-git.ts';

const { lstat, readFile, readlink } = originalFs.promises;
const imageTypes = new Map([
  ['.png', GitImageMediaType.png],
  ['.jpg', GitImageMediaType.jpeg],
  ['.jpeg', GitImageMediaType.jpeg],
  ['.webp', GitImageMediaType.webp],
  ['.gif', GitImageMediaType.gif],
  ['.svg', GitImageMediaType.svg],
]);

interface GitFileContent {
  path: string;
  bytes: Buffer;
  mode: string;
  objectId?: string;
}

export async function readGitFile(
  repoPath: string, path: string, commit?: string, signal?: AbortSignal,
): Promise<GitFileContent> {
  const entry = await runGit(repoPath, commit
    ? [
      'ls-tree',
      '-z',
      commit,
      '--',
      path,
    ]
    : [
      'ls-files',
      '--stage',
      '-z',
      '--',
      path,
    ], { signal });
  const metadata = entry.slice(0, entry.indexOf('\t')).split(' ');
  const mode = metadata[0];
  const objectId = metadata[commit ? 2 : 1];
  if (!objectId) {
    throw new Error('File is not present in the selected revision.');
  }
  if (mode === '040000') {
    throw new Error('Select a file, not a directory.');
  }
  return readGitBlob(repoPath, { path, mode, objectId }, signal);
}

/** Read the immutable object already identified by status or tree/index metadata. */
export async function readGitBlob(
  repoPath: string,
  file: { path: string; mode: string; objectId: string },
  signal?: AbortSignal,
): Promise<GitFileContent> {
  const bytes = file.mode === '160000'
    ? Buffer.from(`Subproject commit ${file.objectId}\n`)
    : await runGit(repoPath, ['cat-file', 'blob', file.objectId], { signal, encoding: 'buffer' });
  return { ...file, bytes };
}

export async function readWorktreeFile(
  repoPath: string, path: string, signal?: AbortSignal,
): Promise<GitFileContent> {
  const absolute = resolve(repoPath, path);
  const tail = relative(resolve(repoPath), absolute);
  if (isAbsolute(tail) || tail === '..' || tail.startsWith(`..${sep}`)) {
    throw new HTTPException(400, { message: 'File path must stay inside the worktree.' });
  }
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) {
    return { path, mode: '120000', bytes: Buffer.from(await readlink(absolute)) };
  }
  if (info.isDirectory()) {
    const sha = (await runGit(absolute, ['rev-parse', 'HEAD'], { signal })).trim();
    const dirty = await runGit(absolute, ['status', '--porcelain'], { signal });
    return {
      path,
      mode: '160000',
      bytes: Buffer.from(`Subproject commit ${sha}${dirty ? '-dirty' : ''}\n`),
    };
  }
  return { path, mode: '100644', bytes: await readFile(absolute, { signal }) };
}

export function isImageDiff(files: ReadonlyArray<{ path: string; mode: string }>) {
  return files.length > 0 && files.every((file) =>
    file.mode.startsWith('100') && imageTypes.has(extname(file.path).toLowerCase()));
}

export function formatFileDiff(
  repoPath: string, original?: GitFileContent, modified?: GitFileContent,
): FileDiffResponse {
  const files = [original, modified].filter((file) => file !== undefined);
  if (isImageDiff(files)) {
    function image(file?: GitFileContent): GitImageResource | undefined {
      if (!file) {
        return undefined;
      }
      const mediaType = imageTypes.get(extname(file.path).toLowerCase())!;
      const query = new URLSearchParams({ repoPath, mediaType });
      if (file.objectId) {
        query.set('blob', file.objectId);
      } else {
        query.set('path', file.path);
        query.set('version', createHash('sha256').update(file.bytes).digest('hex'));
      }
      return { url: `${gitImagePath}?${query}`, mediaType, byteLength: file.bytes.length };
    }

    const svg = files.every((file) => imageTypes.get(extname(file.path).toLowerCase())
      === GitImageMediaType.svg);
    return {
      original: svg ? original?.bytes.toString('utf8') ?? '' : '',
      modified: svg ? modified?.bytes.toString('utf8') ?? '' : '',
      image: { original: image(original), modified: image(modified) },
    };
  }
  if (files.some((file) => file.bytes.includes(0))) {
    throw new Error('Binary files cannot be displayed as text.');
  }
  return {
    original: original?.bytes.toString('utf8') ?? '',
    modified: modified?.bytes.toString('utf8') ?? '',
  };
}
