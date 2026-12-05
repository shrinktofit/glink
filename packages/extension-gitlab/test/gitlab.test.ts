import { afterEach, describe, expect, it, vi } from 'vitest';
import { provider } from '../src/main.ts';

afterEach(() => vi.unstubAllGlobals());
const context = { signal: new AbortController().signal };

describe('GitLab hosting contribution', () => {
  it('uses the squash SHA and separates the project from its deployment prefix', async () => {
    /// @case GitLab under /git returns separate squash and merge SHAs for a nested namespace.
    /// @expect Query the correct project API and retain the squash commit as the coverage target.
    const fetch = vi.fn((url: string) => {
      if (url.endsWith('/metadata')) {
        return Promise.resolve(url === 'https://host/git/api/v4/metadata'
          ? Response.json({ version: '18.1', revision: 'abc', enterprise: false })
          : new Response('{}', { status: 404 }));
      }
      if (url.includes('/commits?')) {
        return Promise.resolve(Response.json(new URL(url).searchParams.get('page') === '1'
          ? [{ id: 'a'.repeat(40) }]
          : []));
      }
      return Promise.resolve(Response.json({
        iid: 7,
        state: 'merged',
        sha: 'a'.repeat(40),
        squash_commit_sha: 'b'.repeat(40),
        merge_commit_sha: 'c'.repeat(40),
        source_branch: 'topic',
        target_branch: 'main',
      }));
    });
    vi.stubGlobal('fetch', fetch);
    const repository = await provider.matchOrigin('https://host/git/group/sub/repo.git', context);
    const result = await repository!.getMergedPullRequest('7', {
      ...context,
      readCredential: () => Promise.resolve(undefined),
    });
    expect(result).toMatchObject({ mergeCommit: 'b'.repeat(40),
      complete: true,
      commits: ['a'.repeat(40)] });
    expect(fetch.mock.calls[2][0])
      .toBe('https://host/git/api/v4/projects/group%2Fsub%2Frepo/merge_requests/7');
  });

  it.each([
    ['git@gitlab.com:group/sub/repo.git', 'group/sub/repo'],
    ['ssh://git@GITLAB.COM:2222/group/my%20repo.git', 'group/my%20repo'],
    ['https://gitlab.com/group/sub/repo/', 'group/sub/repo'],
  ])('extracts namespaces and uses merge request URLs: %s', async (origin, path) => {
    /// @case GitLab.com uses URL or SCP syntax with groups, optional subgroups and .git.
    /// @expect Its own path matcher preserves namespaces and URL encoding without HTTP.
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const repository = await provider.matchOrigin(origin, context);
    expect(repository?.getPullRequestUrl('12'))
      .toBe(`https://gitlab.com/${path}/-/merge_requests/12`);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a missing namespace and non-network origins without probing', async () => {
    /// @case A path lacks a GitLab namespace, or is a local path or remote-helper expression.
    /// @expect No platform match and no HTTP request.
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const origin of [
      'https://gitlab.com/repo.git',
      '../group/repo.git',
      'hg::https://gitlab.com/group/repo.git',
    ]) {
      expect(await provider.matchOrigin(origin, context)).toBeUndefined();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('finds metadata below a deployment prefix without losing the namespace', async () => {
    /// @case A self-managed GitLab instance is deployed at /git with nested groups.
    /// @expect Detect that instance and keep the complete repository path in its MR URL.
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(
      url === 'https://host/git/api/v4/metadata'
        ? new Response('{"version":"18.1","revision":"abc","enterprise":false}')
        : new Response('{}', { status: 404 }),
    )));
    const repository = await provider.matchOrigin('https://host/git/group/sub/repo.git', context);
    expect(repository?.getPullRequestUrl('9'))
      .toBe('https://host/git/group/sub/repo/-/merge_requests/9');
  });

  it('keeps unauthenticated instances unknown when their API cannot identify them', async () => {
    /// @case A custom instance refuses its metadata request.
    /// @expect Do not guess the hosting type from a 401 response.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
    expect(await provider.matchOrigin('https://host/group/repo.git', context)).toBeUndefined();
  });
});
