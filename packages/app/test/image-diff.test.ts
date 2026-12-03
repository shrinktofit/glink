import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FileDiffResponse } from '@glink/protocol/git';
import type { WorkspaceDocument } from '@glink/protocol/workspace';
import {
  createTestGitHostingService,
  createTestWorkspaceRequestHandler,
} from './fixtures/http-api.ts';

const execute = promisify(execFile);
const prefix = join(tmpdir(), 'glink-image-diff-');
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHw'
  + 'AFgAI/ScLbtAAAAABJRU5ErkJggg==',
  'base64',
);
const versions = ['head', 'index', 'working'].map((tag) => Buffer.concat([png, Buffer.from(tag)]));

describe('Image diff API reads real Git and worktree image versions', () => {
  let directory: string;
  let repoPath: string;
  let origin: string;
  let server: Server;
  let hosting: ReturnType<typeof createTestGitHostingService>;
  let initial: string;

  async function git(...args: string[]) {
    return (await execute('git', ['-C', repoPath, ...args], { windowsHide: true })).stdout.trim();
  }

  async function diff(route: string, query: Record<string, string>) {
    const response = await fetch(`${origin}/api/${route}?${new URLSearchParams({ repoPath, ...query })}`);
    const value = await response.json();
    expect(response.status, JSON.stringify(value)).toBe(200);
    return value as FileDiffResponse;
  }

  async function bytes(url: string) {
    const response = await fetch(new URL(url, origin));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^image\//u);
    return Buffer.from(await response.arrayBuffer());
  }

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    repoPath = join(directory, 'repo');
    await mkdir(repoPath);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Image Test');
    await git('config', 'user.email', 'image@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await writeFile(join(repoPath, 'old [1] 图片.png'), versions[0]);
    await git('add', '.');
    await git('commit', '-m', 'Initial image');
    initial = await git('rev-parse', 'HEAD');
    hosting = createTestGitHostingService();
    server = createServer(await createTestWorkspaceRequestHandler({
      glinkHome: join(directory, 'home'),
      gitHosting: hosting,
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
    if (!directory.startsWith(prefix)) {
      throw new Error('Unexpected image fixture directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  it('distinguishes HEAD, index and working images without embedding them in JSON', async () => {
    /// @case Stage one image version, then edit the same image again in the working tree.
    /// @expect Each diff reads its exact two versions and offers no text hunks for a raster image.
    const path = 'old [1] 图片.png';
    await writeFile(join(repoPath, path), versions[1]);
    await git('add', '--', path);
    await writeFile(join(repoPath, path), versions[2]);
    const before = await git('status', '--porcelain');
    const staged = await diff('git/diff', { path, staged: 'true' });
    const unstaged = await diff('git/diff', { path, staged: 'false' });
    expect(staged.image).toBeDefined();
    expect(unstaged.image).toBeDefined();
    expect(await bytes(staged.image!.original!.url)).toEqual(versions[0]);
    expect(await bytes(staged.image!.modified!.url)).toEqual(versions[1]);
    expect(await bytes(unstaged.image!.original!.url)).toEqual(versions[1]);
    expect(await bytes(unstaged.image!.modified!.url)).toEqual(versions[2]);
    expect(staged.image!.original!.byteLength).toBe(versions[0].length);
    expect(staged.original).toBe('');
    expect(staged.modified).toBe('');
    expect(staged.indexPatch).toBeUndefined();
    expect(await git('status', '--porcelain')).toBe(before);
    await writeFile(join(repoPath, path), versions[0]);
    const refreshed = await diff('git/diff', { path, staged: 'false' });
    expect(await bytes(refreshed.image!.modified!.url)).toEqual(versions[0]);
  });

  it('reads historical renames and commit comparisons independently of local edits', async () => {
    /// @case Rename an image, commit another version, then leave local edits.
    /// @expect Compare the requested old/new blobs, including root additions and later deletions.
    const path = 'new 图片.png';
    await git('mv', 'old [1] 图片.png', path);
    await git('commit', '-m', 'Rename image');
    const renamed = await git('rev-parse', 'HEAD');
    const rename = await diff('git/commit-diff', { sha: renamed, path });
    expect(await bytes(rename.image!.original!.url)).toEqual(versions[0]);
    expect(await bytes(rename.image!.modified!.url)).toEqual(versions[0]);
    await git('commit', '--allow-empty', '-m', 'Intervening commit');
    await writeFile(join(repoPath, path), versions[1]);
    await git('commit', '-am', 'Change image');
    const target = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, path), versions[2]);
    await git('add', '--', path);
    const comparison = await diff('git/commit-diff', { sha: target, base: renamed, path });
    expect(await bytes(comparison.image!.original!.url)).toEqual(versions[0]);
    expect(await bytes(comparison.image!.modified!.url)).toEqual(versions[1]);
    const added = await diff('git/commit-diff', { sha: initial, path: 'old [1] 图片.png' });
    expect(added.image!.original).toBeUndefined();
    expect(await bytes(added.image!.modified!.url)).toEqual(versions[0]);
    await git('rm', '-f', path);
    await git('commit', '-m', 'Delete image');
    const removed = await diff('git/commit-diff', { sha: await git('rev-parse', 'HEAD'), path });
    expect(removed.image!.modified).toBeUndefined();
    expect(await bytes(removed.image!.original!.url)).toEqual(versions[1]);
  });

  it('supports workspace additions and deletions and retains SVG source text', async () => {
    /// @case A workspace has a new PNG and a modified SVG, then a deleted tracked image.
    /// @expect Share image resources across workspace routes and preserve SVG's text diff.
    const original = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    const modified = original.replace('width="10"', 'width="20"');
    await writeFile(join(repoPath, 'icon.svg'), original);
    await git('add', '.');
    await git('commit', '-m', 'Add SVG');
    await writeFile(join(repoPath, 'icon.svg'), modified);
    await writeFile(join(repoPath, 'new.png'), versions[2]);
    const response = await fetch(`${origin}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Image workspace', worktreePaths: [repoPath] }),
    });
    const workspace = await response.json() as WorkspaceDocument;
    expect(response.status).toBe(200);
    const route = `workspaces/${workspace.id}/diff`;
    const scope = { projectId: workspace.projects[0].id, staged: 'false' };
    const added = await diff(route, { ...scope, path: 'new.png' });
    expect(added.image!.original).toBeUndefined();
    expect(await bytes(added.image!.modified!.url)).toEqual(versions[2]);
    const svg = await diff(route, { ...scope, path: 'icon.svg' });
    expect(svg.original).toBe(original);
    expect(svg.modified).toBe(modified);
    expect(svg.image!.modified!.mediaType).toBe('image/svg+xml');
    expect(await bytes(svg.image!.modified!.url)).toEqual(Buffer.from(modified));
    await rm(join(repoPath, 'old [1] 图片.png'));
    const removed = await diff(route, { ...scope, path: 'old [1] 图片.png' });
    expect(removed.image!.modified).toBeUndefined();
    expect(await bytes(removed.image!.original!.url)).toEqual(versions[0]);
  });

  it('rejects image resource paths outside the requested worktree', async () => {
    /// @case An image URL is edited to read a sibling file outside the repository.
    /// @expect Refuse the request without serving that file.
    await writeFile(join(directory, 'outside.png'), versions[2]);
    const query = new URLSearchParams({
      repoPath,
      path: '../outside.png',
      mediaType: 'image/png',
    });
    const response = await fetch(`${origin}/api/git/image?${query}`);
    expect(response.status).toBe(400);
  });
});
