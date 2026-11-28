import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pullRequestLinksPath } from '@glink/protocol/git-hosting';
import { builtinExtensionRegistry } from '../src/extensions/builtin-extension-registry.ts';
import { GlinkServer } from '../src/server.ts';
import { runGit } from '../src/git/run-git.ts';

const prefix = join(tmpdir(), 'glink-hosting-http-');

describe('Built-in hosting extensions through Glink HTTP with temporary repositories', () => {
  let directory: string;
  let repoPath: string;
  let app: GlinkServer;
  let forge: Server;
  let forgeUrl: string;
  let metadataReads: string[];

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    repoPath = join(directory, 'repo');
    const webRoot = join(directory, 'web');
    await mkdir(repoPath);
    await mkdir(webRoot);
    await writeFile(join(webRoot, 'index.html'), '<main>Fixture</main>');
    await runGit(repoPath, ['init', '-q']);
    metadataReads = [];
    forge = createServer((request, response) => {
      metadataReads.push(request.url!);
      if (request.url === '/git/api/v1/version') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
          .end('{"version":"1.26.0"}');
      } else {
        response.writeHead(404).end();
      }
    });
    const listening = once(forge, 'listening');
    forge.listen(0, '127.0.0.1');
    await listening;
    const address = forge.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP fixture server.');
    }
    forgeUrl = `http://127.0.0.1:${address.port}`;
    app = await GlinkServer.start({
      glinkHome: join(directory, 'home'),
      glinkVersion: '1.2.3',
      webRoot,
      cacheFrontendFiles: false,
      host: '127.0.0.1',
      port: 0,
      extensionDirectories: builtinExtensionRegistry,
    });
  });

  afterEach(async () => {
    await app.close();
    await new Promise<void>((fulfill, reject) => forge.close((error) =>
      error ? reject(error) : fulfill()));
    if (!resolve(directory).startsWith(resolve(prefix))) {
      throw new Error('Unexpected temporary hosting HTTP directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  async function links(ids = ['12', '13']) {
    const query = new URLSearchParams({ repoPath });
    for (const id of ids) {
      query.append('id', id);
    }
    const response = await fetch(new URL(`${pullRequestLinksPath}?${query}`, app.url));
    expect(response.status).toBe(200);
    return response.json();
  }

  it('loads the built GitHub and GitLab packages and selects per-origin repository bindings',
    async () => {
      /// @case One temporary repository changes from public GitHub to a nested GitLab origin.
      /// @expect Installed built-in extensions activate and return PR URLs through HTTP.
      await runGit(repoPath, [
        'remote',
        'add',
        'origin',
        'git@github.com:owner/repo.git',
      ]);
      expect(await links()).toEqual({ links: {
        12: 'https://github.com/owner/repo/pull/12',
        13: 'https://github.com/owner/repo/pull/13',
      } });
      await runGit(repoPath, [
        'remote',
        'set-url',
        'origin',
        'git@gitlab.com:group/sub/repo.git',
      ]);
      expect(await links(['9'])).toEqual({ links: {
        9: 'https://gitlab.com/group/sub/repo/-/merge_requests/9',
      } });
    });

  it('detects the local Gitea fixture and reuses detection for subsequent PR batches', async () => {
    /// @case A Gitea-compatible test server uses a prefix and dynamic HTTP port.
    /// @expect Detect through the installed package and reuse its binding without per-ID HTTP.
    await runGit(repoPath, [
      'remote',
      'add',
      'origin',
      `${forgeUrl}/git/owner/repo.git`,
    ]);
    expect(await links(['1'])).toEqual({ links: { 1: `${forgeUrl}/git/owner/repo/pulls/1` } });
    const reads = metadataReads.length;
    expect(metadataReads).toContain('/git/api/v1/version');
    expect(await links(['2', '3'])).toEqual({ links: {
      2: `${forgeUrl}/git/owner/repo/pulls/2`,
      3: `${forgeUrl}/git/owner/repo/pulls/3`,
    } });
    expect(metadataReads).toHaveLength(reads);
  });

  it('keeps missing origins plain and rejects invalid lookup requests', async () => {
    /// @case Only upstream exists; clients also submit a zero ID and an unsupported method.
    /// @expect Do not choose another remote; validate requests before running detection.
    await runGit(repoPath, [
      'remote',
      'add',
      'upstream',
      'https://github.com/owner/repo.git',
    ]);
    expect(await links()).toEqual({ links: {} });
    const invalid = await fetch(new URL(`${pullRequestLinksPath}?repoPath=x&id=0`, app.url));
    expect(invalid.status).toBe(400);
    const wrongMethod = await fetch(new URL(pullRequestLinksPath, app.url), { method: 'POST' });
    expect(wrongMethod.status).toBe(405);
    expect(metadataReads).toEqual([]);
  });
});
