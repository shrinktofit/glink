import { ContributionPointService } from '@glink/contribution-point-service';
import {
  gitHostingContributionPoint,
  gitHostingProviderSchema,
  gitHostingRepositorySchema,
  pullRequestLinksSchema,
  type GitHostingProvider,
  type GitHostingRepository,
  type PullRequestLinks,
} from '@glink/protocol/git-hosting';
import type { ExtensionContributionSource } from '@glink/protocol/extension-main';
import { runGit } from './run-git.ts';

interface RegisteredProvider {
  source: ExtensionContributionSource;
  provider: GitHostingProvider;
}

interface MatchedRepository {
  source: ExtensionContributionSource;
  repository: GitHostingRepository;
}

/** The Git subsystem owns the hosting contract; the extension host never interprets it. */
export class GitHostingService {
  constructor(contributions: ContributionPointService<ExtensionContributionSource>) {
    this._contributions = contributions;
    contributions.registerPoint({
      id: gitHostingContributionPoint,
      schema: gitHostingProviderSchema,
      handler: {
        added: ({ sourceId, source, value }) => {
          this._providers.set(sourceId, { source, provider: value });
          this._repositories.clear();
        },
        removed: ({ sourceId }) => {
          this._providers.delete(sourceId);
          this._repositories.clear();
        },
      },
    });
  }

  async pullRequestLinks(
    repoPath: string, ids: readonly string[], signal: AbortSignal,
  ): Promise<PullRequestLinks> {
    const readSignal = AbortSignal.any([signal, this._lifecycle.signal]);
    const remotes = (await runGit(repoPath, ['remote'], { signal: readSignal })).trim().split('\n');
    if (!remotes.includes('origin')) {
      return { links: {} };
    }
    const origin = (await runGit(repoPath, ['remote', 'get-url', 'origin'], {
      signal: readSignal,
    })).trim();
    const match = await this._repository(origin);
    readSignal.throwIfAborted();
    if (!match || match.source.signal.aborted) {
      return { links: {} };
    }
    const links: Record<string, string> = {};
    for (const id of new Set(ids)) {
      try {
        const url = match.repository.getPullRequestUrl(id);
        if (url !== undefined) {
          // The core admits only HTTP(S) links, for both browser clients and shell.openExternal.
          links[id] = pullRequestLinksSchema.parse({ links: { [id]: url } }).links[id];
        }
      } catch (cause) {
        console.error(`Could not construct a PR link using '${match.source.extensionId}':`, cause);
      }
    }
    return { links };
  }

  close() {
    this._lifecycle.abort();
    this._contributions.unregisterPoint(gitHostingContributionPoint);
    this._repositories.clear();
  }

  private readonly _contributions: ContributionPointService<ExtensionContributionSource>;
  private readonly _lifecycle = new AbortController();
  private readonly _providers = new Map<string, RegisteredProvider>();
  private readonly _repositories = new Map<string, Promise<MatchedRepository | undefined>>();

  private _repository(origin: string) {
    const existing = this._repositories.get(origin);
    if (existing) {
      return existing;
    }
    const pending = this._findRepository(origin).then(
      (match) => {
        // A failed probe may succeed later; don't cache negative results forever.
        if (!match && this._repositories.get(origin) === pending) {
          this._repositories.delete(origin);
        }
        return match;
      },
      (cause: unknown) => {
        if (this._repositories.get(origin) === pending) {
          this._repositories.delete(origin);
        }
        throw cause;
      },
    );
    this._repositories.set(origin, pending);
    return pending;
  }

  private async _findRepository(origin: string): Promise<MatchedRepository | undefined> {
    // Sequential matching preserves publication order, independent of network completion order.
    for (const entry of [...this._providers.values()]) {
      this._lifecycle.signal.throwIfAborted();
      if (entry.source.signal.aborted) {
        continue;
      }
      const signal = AbortSignal.any([
        this._lifecycle.signal,
        entry.source.signal,
        AbortSignal.timeout(5000),
      ]);
      try {
        const repository = await entry.provider.matchOrigin(origin, { signal });
        if (repository !== undefined && !signal.aborted) {
          return { source: entry.source, repository: gitHostingRepositorySchema.parse(repository) };
        }
      } catch (cause) {
        this._lifecycle.signal.throwIfAborted();
        if (!entry.source.signal.aborted) {
          console.error(`Git hosting provider '${entry.source.extensionId}' failed:`, cause);
        }
      }
    }
    return undefined;
  }
}
