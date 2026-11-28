import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ContributionPointService } from '@glink/contribution-point-service';
import {
  contributionIdSchema,
  extensionManifestSchema,
  type ExtensionManifest,
  type ManifestContext,
  type ManifestFunction,
} from '@glink/protocol/extensions';
import type {
  ExtensionContributionSource,
  MainExtensionModule,
} from '@glink/protocol/extension-main';

const extensionPackageSchema = z.object({
  'version': z.unknown().optional(),
  'glink-manifest': z.string().min(1).refine((resource) =>
    win32.parse(resource).root === ''
    && !/^[a-z][a-z\d+.-]*:/iu.test(resource)
    && !resource.split(/[\\/]/u).includes('..'),
  'glink-manifest must be a relative path without ".." segments.'),
});

interface PublishedContribution {
  pointId: string;
  sourceId: string;
  source: ExtensionContributionSource;
  value: unknown;
}

interface LoadedExtension {
  manifest: ExtensionManifest;
  controller: AbortController;
  contributions: PublishedContribution[];
}

/** Owns extension packages and their publications, independently of contribution consumers. */
export class ExtensionHost {
  static async open(
    directories: readonly string[],
    contributions: ContributionPointService<ExtensionContributionSource>,
    manifestContext: ManifestContext,
  ) {
    const host = new ExtensionHost(contributions, manifestContext);
    for (const directory of directories) {
      try {
        await host._load(directory);
      } catch (cause) {
        host._failures.push({ directory, error: String(cause) });
        console.error(`Could not load extension '${directory}':`, cause);
      }
    }
    return host;
  }

  get failures(): ReadonlyArray<{ directory: string; error: string }> {
    return this._failures;
  }

  close() {
    const errors: unknown[] = [];
    for (const extension of this._loaded.values()) {
      extension.controller.abort();
      for (const entry of [...extension.contributions].reverse()) {
        try {
          this._contributions.unregisterContribution(entry.pointId, entry.sourceId);
        } catch (cause) {
          errors.push(cause);
        }
      }
    }
    this._loaded.clear();
    if (errors.length) {
      throw new AggregateError(errors, 'Extension cleanup failed.');
    }
  }

  private constructor(
    contributions: ContributionPointService<ExtensionContributionSource>,
    manifestContext: ManifestContext,
  ) {
    this._contributions = contributions;
    this._manifestContext = manifestContext;
  }

  private readonly _contributions: ContributionPointService<ExtensionContributionSource>;
  private readonly _manifestContext: ManifestContext;
  private readonly _loaded = new Map<string, LoadedExtension>();
  private readonly _failures: Array<{ directory: string; error: string }> = [];

  private async _load(directory: string) {
    const canonical = await realpath(directory);
    const packageFile = await this._file(canonical, 'package.json');
    const packageJson = extensionPackageSchema.parse(
      JSON.parse(await readFile(packageFile, 'utf8')),
    );
    const manifestFile = await this._file(canonical, packageJson['glink-manifest']);
    const manifestDirectory = dirname(manifestFile);
    const manifestModule = await import(/* @vite-ignore */
      pathToFileURL(manifestFile).href) as { default: ManifestFunction };
    const manifest = extensionManifestSchema.parse(manifestModule.default(this._manifestContext));
    manifest.version ??= extensionManifestSchema.shape.version.parse(packageJson.version)
      ?? '0.0.0';
    if (this._loaded.has(manifest.id)) {
      throw new Error(`Duplicate extension: ${manifest.id}`);
    }
    const staged = new Map<string, PublishedContribution>();
    const published: PublishedContribution[] = [];
    const controller = new AbortController();
    try {
      const mainFile = await this._file(canonical, manifest.main, manifestDirectory);
      const module: MainExtensionModule = await import(/* @vite-ignore */
        pathToFileURL(mainFile).href);
      if (typeof module.activate !== 'function') {
        throw new Error('Extension main module must export activate(context).');
      }
      await module.activate({
        extensionId: manifest.id,
        signal: controller.signal,
        contributions: {
          register(pointId, id, value) {
            controller.signal.throwIfAborted();
            contributionIdSchema.parse(id);
            const key = `${pointId}:${id}`;
            if (staged.has(key)) {
              throw new Error(`Duplicate contribution: ${key}`);
            }
            staged.set(key, {
              pointId,
              sourceId: `${manifest.id}:${id}`,
              source: {
                extensionId: manifest.id,
                contributionId: id,
                signal: controller.signal,
              },
              value,
            });
          },
        },
      });
      for (const entry of staged.values()) {
        // Registry mutation precedes delivery; include the current entry in rollback on failure.
        published.push(entry);
        this._contributions.registerContribution(entry.pointId, entry);
      }
      this._loaded.set(manifest.id, { manifest, controller, contributions: published });
    } catch (cause) {
      controller.abort(cause);
      const errors: unknown[] = [cause];
      for (const entry of published.reverse()) {
        try {
          this._contributions.unregisterContribution(entry.pointId, entry.sourceId);
        } catch (cleanupError) {
          errors.push(cleanupError);
        }
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, 'Extension activation and rollback failed.', { cause });
      }
      throw cause;
    }
  }

  private async _file(directory: string, resource: string, base = directory) {
    if (isAbsolute(resource)) {
      throw new Error('Extension resource paths must be relative.');
    }
    const file = await realpath(resolve(base, resource));
    const path = relative(directory, file);
    if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
      throw new Error('Extension resource is outside its directory.');
    }
    return file;
  }
}
