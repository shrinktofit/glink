import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContributionPointService } from '@glink/contribution-point-service';
import {
  gitHostingContributionPoint,
} from '@glink/protocol/git-hosting';
import type { ExtensionContributionSource } from '@glink/protocol/extension-main';
import { GitHostingService } from '../src/git/git-hosting-service.ts';
import { runGit } from '../src/git/run-git.ts';

const prefix = join(tmpdir(), 'glink-hosting-service-');

describe('Git hosting contributions consumed against temporary Git repositories', () => {
  let directory: string;
  let registry: ContributionPointService<ExtensionContributionSource>;
  let hosting: GitHostingService;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    await runGit(directory, ['init', '-q']);
    registry = new ContributionPointService(vi.fn());
    hosting = new GitHostingService(registry);
  });

  afterEach(async () => {
    hosting.close();
    vi.restoreAllMocks();
    if (!resolve(directory).startsWith(resolve(prefix))) {
      throw new Error('Unexpected temporary hosting directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  function publish(id: string, provider: unknown) {
    registry.registerContribution(gitHostingContributionPoint, {
      sourceId: id,
      source: {
        extensionId: id,
        contributionId: id,
        signal: new AbortController().signal,
      },
      value: provider,
    });
  }

  it('uses Git URL rewriting, keeps publication order and shares positive detection', async () => {
    /// @case Concurrent clients request IDs; two providers match the same rewritten origin.
    /// @expect Git supplies the expanded URL, the first publisher wins and matching runs once.
    await runGit(directory, [
      'remote',
      'add',
      'origin',
      'alias:repo.git',
    ]);
    await runGit(directory, ['config', 'url.https://github.com/owner/.insteadOf', 'alias:']);
    const first = vi.fn().mockResolvedValue({
      getPullRequestUrl: (id: string) => `https://first/owner/repo/pull/${id}`,
    });
    const second = vi.fn().mockResolvedValue({
      getPullRequestUrl: (id: string) => `https://second/owner/repo/pull/${id}`,
    });
    publish('first', { matchOrigin: first });
    publish('second', { matchOrigin: second });
    const results = await Promise.all([
      hosting.pullRequestLinks(directory, ['1', '1'], signal),
      hosting.pullRequestLinks(directory, ['2'], signal),
    ]);
    expect(results).toEqual([
      { links: { 1: 'https://first/owner/repo/pull/1' } },
      { links: { 2: 'https://first/owner/repo/pull/2' } },
    ]);
    expect(first).toHaveBeenCalledExactlyOnceWith('https://github.com/owner/repo.git',
      { signal: expect.any(AbortSignal) });
    expect(second).not.toHaveBeenCalled();
  });

  it('handles absent origins and contribution withdrawal', async () => {
    /// @case A repository has no origin, then gains one; the selected provider later unloads.
    /// @expect No origin means no match; withdrawal makes the next provider eligible immediately.
    const first = vi.fn().mockResolvedValue({
      getPullRequestUrl: () => 'https://first/pr/1',
    });
    publish('first', { matchOrigin: first });
    expect(await hosting.pullRequestLinks(directory, ['1'], signal)).toEqual({ links: {} });
    expect(first).not.toHaveBeenCalled();
    await runGit(directory, [
      'remote',
      'add',
      'origin',
      'https://host/owner/repo.git',
    ]);
    publish('second', { matchOrigin: () => Promise.resolve({
      getPullRequestUrl: () => 'https://second/pr/1',
    }) });
    expect(await hosting.pullRequestLinks(directory, ['1'], signal))
      .toEqual({ links: { 1: 'https://first/pr/1' } });
    registry.unregisterContribution(gitHostingContributionPoint, 'first');
    expect(await hosting.pullRequestLinks(directory, ['1'], signal))
      .toEqual({ links: { 1: 'https://second/pr/1' } });
  });

  it('retries unknown hosts and scopes bindings to each origin', async () => {
    /// @case A previously unknown host becomes reachable, then origin changes to a different repo.
    /// @expect Retry the unknown result; do not reuse a repository binding for another URL.
    await runGit(directory, [
      'remote',
      'add',
      'origin',
      'https://host/owner/first.git',
    ]);
    let available = false;
    const match = vi.fn((url: string) => Promise.resolve(available
      ? {
        getPullRequestUrl: (id: string) => `${url.slice(0, -4)}/pull/${id}`,
      }
      : undefined));
    publish('provider', { matchOrigin: match });
    expect(await hosting.pullRequestLinks(directory, ['1'], signal)).toEqual({ links: {} });
    available = true;
    expect(await hosting.pullRequestLinks(directory, ['1'], signal))
      .toEqual({ links: { 1: 'https://host/owner/first/pull/1' } });
    await runGit(directory, [
      'remote',
      'set-url',
      'origin',
      'https://host/owner/second.git',
    ]);
    expect(await hosting.pullRequestLinks(directory, ['1'], signal))
      .toEqual({ links: { 1: 'https://host/owner/second/pull/1' } });
    expect(match).toHaveBeenCalledTimes(3);
  });

  it('isolates provider failures and refuses executable URL schemes', async () => {
    /// @case One extension throws; another returns one invalid URL and one valid URL.
    /// @expect Report errors, continue matching and return only safe HTTP(S) links.
    const report = vi.spyOn(console, 'error').mockImplementation(vi.fn());
    await runGit(directory, [
      'remote',
      'add',
      'origin',
      'https://host/owner/repo.git',
    ]);
    publish('broken', { matchOrigin: () => Promise.reject(new Error('Provider failed.')) });
    publish('next', { matchOrigin: () => Promise.resolve({
      getPullRequestUrl: (id: string) => id === '1' ? 'javascript:alert(1)' : 'https://host/pr/2',
    }) });
    expect(await hosting.pullRequestLinks(directory, ['1', '2'], signal))
      .toEqual({ links: { 2: 'https://host/pr/2' } });
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('uses the exact HTTP origin path and username for saved Git credentials', async () => {
    /// @case Git credentials are scoped to a URL without .git and to a particular username.
    /// @expect Reuse those credentials even when the platform requests the canonical clone URL.
    const file = join(directory, 'credentials');
    await writeFile(file, 'https://fixture:token@host/owner/repo\n', { mode: 0o600 });
    await runGit(directory, ['config', 'credential.helper', '']);
    await runGit(directory, [
      'config',
      '--add',
      'credential.helper',
      `store --file=${file.replaceAll('\\', '/')}`,
    ]);
    await runGit(directory, ['config', 'credential.useHttpPath', 'true']);
    await runGit(directory, [
      'remote',
      'add',
      'origin',
      'https://fixture@host/owner/repo',
    ]);
    publish('fixture', { matchOrigin: () => Promise.resolve({
      getPullRequestUrl: () => 'https://host/owner/repo/pulls/7',
    }) });
    const matched = await hosting.readRepository(directory, signal);
    expect(await matched!.context.readCredential('https://host/owner/repo.git'))
      .toEqual({ username: 'fixture', password: 'token' });
    await runGit(directory, [
      'remote',
      'set-url',
      'origin',
      'https://fixture@host/other/repo',
    ]);
    const missing = await hosting.readRepository(directory, signal);
    expect(await missing!.context.readCredential('https://host/other/repo.git')).toBeUndefined();
  });
});
