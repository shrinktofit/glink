import { afterEach, describe, expect, it, vi } from 'vitest';
import { provider } from '../src/main.ts';

afterEach(() => vi.unstubAllGlobals());
const context = { signal: new AbortController().signal };

describe('GitHub hosting contribution', () => {
  it.each([
    ['git@github.com:owner/repo.git', 'owner/repo'],
    ['ssh://git@GITHUB.COM:2222/owner/repo.git', 'owner/repo'],
    ['https://user:secret@github.com/owner/my%20repo.git/', 'owner/my%20repo'],
    ['https://github.com/owner/repo', 'owner/repo'],
  ])('recognizes public origins and builds PR links without HTTP: %s', async (origin, path) => {
    /// @case Public GitHub uses SCP or URL syntax, optional .git and encoded path characters.
    /// @expect The extension extracts exactly owner/repo and builds credential-free web links.
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const repository = await provider.matchOrigin(origin, context);
    expect(repository?.getPullRequestUrl('123')).toBe(`https://github.com/${path}/pull/123`);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'https://github.com/repo.git',
    'https://github.com/group/sub/repo.git',
    './owner/repo.git',
    'hg::https://github.com/owner/repo.git',
  ])('refuses non-GitHub repository paths without probing: %s', async (origin) => {
    /// @case The path has an invalid segment count, is local, or uses a remote helper.
    /// @expect Hosting validation stays in the extension and no HTTP request is made.
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await provider.matchOrigin(origin, context)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('recognizes Enterprise metadata without accepting generic version responses', async () => {
    /// @case A custom host provides GitHub Enterprise metadata, then an unrelated version object.
    /// @expect Match only the platform-specific response and preserve the HTTPS port.
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      installed_version: '3.20.0',
      verifiable_password_authentication: true,
    }))).mockResolvedValueOnce(new Response('{"version":"1.0"}'));
    vi.stubGlobal('fetch', fetch);
    const repository = await provider.matchOrigin('https://host:8443/owner/repo.git', context);
    expect(repository?.getPullRequestUrl('7')).toBe('https://host:8443/owner/repo/pull/7');
    expect(fetch.mock.calls[0][0]).toBe('https://host:8443/api/v3/meta');
    expect(await provider.matchOrigin('https://other/owner/repo.git', context)).toBeUndefined();
  });
});
