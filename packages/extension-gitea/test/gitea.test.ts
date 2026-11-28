import { afterEach, describe, expect, it, vi } from 'vitest';
import { provider } from '../src/main.ts';

afterEach(() => vi.unstubAllGlobals());
const context = { signal: new AbortController().signal };

describe('Gitea hosting contribution', () => {
  it.each([
    ['http://host:3000/git/owner/repo.git', 'git/owner/repo'],
    ['http://host:3000/git/owner/my%20repo/', 'git/owner/my%20repo'],
  ])('preserves deployment prefixes and HTTP ports: %s', async (origin, path) => {
    /// @case Gitea uses a deployment prefix, encoded repository names and an optional .git.
    /// @expect Its own matcher separates prefix/owner/repo and avoids any per-PR lookup.
    const fetch = vi.fn().mockResolvedValue(new Response('{"version":"1.26.0"}'));
    vi.stubGlobal('fetch', fetch);
    const repository = await provider.matchOrigin(origin, context);
    expect(fetch.mock.calls[0][0]).toBe('http://host:3000/git/api/v1/version');
    expect(repository?.getPullRequestUrl('8')).toBe(`http://host:3000/${path}/pulls/8`);
    repository?.getPullRequestUrl('9');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('rejects missing owners and non-network origins without probing', async () => {
    /// @case A repository lacks its owner, or uses a file path or explicit remote helper.
    /// @expect The extension rejects it before making any platform detection request.
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const origin of [
      'https://host/repo.git',
      'file:///tmp/owner/repo.git',
      'hg::https://host/owner/repo.git',
    ]) {
      expect(await provider.matchOrigin(origin, context)).toBeUndefined();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('supports the Forgejo-compatible version endpoint and refuses non-API responses', async () => {
    /// @case The same API is served by Forgejo; an unrelated host serves an HTML page instead.
    /// @expect Compatible pull links work, while a 200 HTML response is not accepted as a match.
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('{"version":"11.0.0+gitea-1.22.0"}'))
      .mockResolvedValueOnce(new Response('<html>Not an API</html>')));
    const repository = await provider.matchOrigin('git@forge:owner/repo.git', context);
    expect(repository?.getPullRequestUrl('2')).toBe('https://forge/owner/repo/pulls/2');
    expect(await provider.matchOrigin('https://other/owner/repo.git', context)).toBeUndefined();
  });
});
