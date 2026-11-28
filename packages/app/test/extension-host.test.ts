import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ContributionPointService } from '@glink/contribution-point-service';
import { extensionManifestSchema } from '@glink/protocol/extensions';
import type { ExtensionContributionSource } from '@glink/protocol/extension-main';
import { ExtensionHost } from '../src/extensions/extension-host.ts';

const prefix = join(tmpdir(), 'glink-extension-host-');
const manifestContext = { glinkVersion: '1.2.3-beta.1+test' };

describe('Extension activation and contribution publication lifetimes', () => {
  let directory: string;
  let host: ExtensionHost | undefined;
  let registry: ContributionPointService<ExtensionContributionSource>;

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    registry = new ContributionPointService(vi.fn());
    vi.spyOn(console, 'error').mockImplementation(vi.fn());
  });

  afterEach(async () => {
    host?.close();
    host = undefined;
    vi.restoreAllMocks();
    if (!resolve(directory).startsWith(resolve(prefix))) {
      throw new Error('Unexpected temporary extension directory.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  async function extension(name: string, source: string, main = './main.js') {
    const root = join(directory, name);
    await mkdir(join(root, 'lib'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name,
      'type': 'module',
      'glink-manifest': './lib/manifest.js',
    }));
    await writeFile(join(root, 'lib/manifest.js'), `export default () => (${JSON.stringify({
      id: name,
      name,
      main,
    })});`);
    await writeFile(join(root, 'lib/main.js'), source);
    return root;
  }

  it.each([
    { version: undefined, expected: undefined },
    { version: '2.3.4', expected: '2.3.4' },
    { version: '2.3.4-beta.1+build.5', expected: '2.3.4-beta.1+build.5' },
    { version: '', expected: '0.0.0' },
    { version: 'invalid', expected: '0.0.0' },
    { version: 42, expected: '0.0.0' },
  ])('normalizes the optional manifest version: $version', ({ version, expected }) => {
    /// @case A declaration omits its version or supplies a valid or invalid version.
    /// @expect Preserve valid semver strings; invalid versions become 0.0.0, absent stays absent.
    const manifest = extensionManifestSchema.parse({
      id: 'versioned',
      name: 'Versioned',
      main: './main.js',
      version,
    });

    expect(manifest.version).toBe(expected);
  });

  it.each(['2.3.4-beta.1+build.5', 'invalid', 42])(
    'loads an extension without manifest.version using package version %s', async (version) => {
      /// @case A manifest omits its version and package.json contains a valid or invalid version.
      /// @expect Version fallback never prevents the extension's contributions from loading.
      const root = await extension('package-version', `export function activate(context) {
        context.contributions.register('actions', 'action', 'loaded');
      }`);
      await writeFile(join(root, 'package.json'), JSON.stringify({
        'type': 'module',
        'glink-manifest': './lib/manifest.js',
        version,
      }));
      const added = vi.fn();
      registry.registerPoint({
        id: 'actions',
        schema: z.string(),
        handler: { added, removed: vi.fn() },
      });

      host = await ExtensionHost.open([root], registry, manifestContext);

      expect(host.failures).toEqual([]);
      expect(added.mock.calls[0][0].value).toBe('loaded');
    },
  );

  it('publishes contributions without declarations and withdraws them on close', async () => {
    /// @case A manifest declares no contributions; activation registers before the consumer exists.
    /// @expect The point receives validated data and source context, followed by one withdrawal.
    const root = await extension('producer', `export function activate(context) {
      context.contributions.register('actions', 'action', 'save');
    }`);
    host = await ExtensionHost.open([root], registry, manifestContext);
    expect(host.failures).toEqual([]);
    const added = vi.fn();
    const removed = vi.fn();
    registry.registerPoint({ id: 'actions', schema: z.string(), handler: { added, removed } });
    expect(added.mock.calls[0][0]).toMatchObject({
      sourceId: 'producer:action',
      source: { extensionId: 'producer', contributionId: 'action' },
      value: 'save',
    });
    const signal = added.mock.calls[0][0].source.signal as AbortSignal;
    host.close();
    expect(signal.aborted).toBe(true);
    expect(removed).toHaveBeenCalledOnce();
  });

  it('does not publish partial activation and continues loading healthy extensions', async () => {
    /// @case The first extension registers then throws; another activates successfully.
    /// @expect Consumers see only the healthy extension and the failed activation is reported.
    const bad = await extension('broken', `export function activate(context) {
      context.contributions.register('actions', 'action', 'partial');
      throw new Error('Activation failed');
    }`);
    const good = await extension('healthy', `export function activate(context) {
      context.contributions.register('actions', 'action', 'complete');
    }`);
    const added = vi.fn();
    registry.registerPoint({ id: 'actions',
      schema: z.string(),
      handler: { added, removed: vi.fn() } });
    host = await ExtensionHost.open([bad, good], registry, manifestContext);
    expect(host.failures).toHaveLength(1);
    expect(added.mock.calls.map(([entry]) => entry.value)).toEqual(['complete']);
  });

  it('passes the host version to a manifest that selects its relative main entry', async () => {
    /// @case A manifest in metadata uses the Glink semver to select its main module in lib.
    /// @expect Pass the exact version to the factory and load its returned main entry.
    const root = await extension('custom-entry', `export function activate(context) {
      context.contributions.register('actions', 'action', 'custom');
    }`);
    await mkdir(join(root, 'metadata'));
    await writeFile(join(root, 'lib/manifest.js'), `export default ({ glinkVersion }) => ({
      id: 'custom-entry',
      name: 'Custom entry',
      version: '0.0.0',
      main: '../lib/main-' + glinkVersion + '.js',
    });`);
    await rename(join(root, 'lib/manifest.js'), join(root, 'metadata/extension.js'));
    await rename(join(root, 'lib/main.js'),
      join(root, 'lib', `main-${manifestContext.glinkVersion}.js`));
    await writeFile(join(root, 'package.json'), JSON.stringify({
      'type': 'module',
      'glink-manifest': './metadata/extension.js',
    }));
    const added = vi.fn();
    registry.registerPoint({
      id: 'actions',
      schema: z.string(),
      handler: { added, removed: vi.fn() },
    });

    host = await ExtensionHost.open([root], registry, manifestContext);

    expect(host.failures).toEqual([]);
    expect(added).toHaveBeenCalledOnce();
    expect(added.mock.calls[0][0].value).toBe('custom');
  });

  it('rejects a manifest entry outside the package home', async () => {
    /// @case An extension package points its manifest at an existing sibling module.
    /// @expect Report the invalid package without importing the outside manifest.
    const root = await extension('outside-manifest', 'export function activate() {}');
    await writeFile(join(directory, 'outside.js'), 'throw new Error("Outside manifest imported");');
    await writeFile(join(root, 'package.json'), JSON.stringify({
      'type': 'module',
      'glink-manifest': '../outside.js',
    }));

    host = await ExtensionHost.open([root], registry, manifestContext);

    expect(host.failures).toHaveLength(1);
    expect(host.failures[0].error).toContain('glink-manifest');
    expect(host.failures[0].error).not.toContain('Outside manifest imported');
  });

  it('allows activation without registering any contributions', async () => {
    /// @case An extension activates without providing a contribution.
    /// @expect It loads successfully and closes without requiring a declaration or registration.
    const root = await extension('empty', 'export function activate() {}');

    host = await ExtensionHost.open([root], registry, manifestContext);

    expect(host.failures).toEqual([]);
    expect(() => host!.close()).not.toThrow();
  });

  it('rejects duplicate runtime registrations', async () => {
    /// @case Activation registers the same contribution ID twice at one point.
    /// @expect Fail the extension without publishing any contribution.
    const root = await extension('invalid', `export function activate(context) {
      context.contributions.register('actions', 'action', 'one');
      context.contributions.register('actions', 'action', 'two');
    }`);
    const added = vi.fn();
    registry.registerPoint({ id: 'actions',
      schema: z.string(),
      handler: { added, removed: vi.fn() } });
    host = await ExtensionHost.open([root], registry, manifestContext);
    expect(host.failures).toHaveLength(1);
    expect(host.failures[0].error).toContain('Duplicate contribution');
    expect(added).not.toHaveBeenCalled();
  });

  it('rejects main entry paths outside the extension directory', async () => {
    /// @case A manifest names a module outside its extension directory.
    /// @expect Reject the package before importing that module.
    const root = await extension('outside', 'export function activate() {}', '../../outside.js');
    await writeFile(join(directory, 'outside.js'), 'throw new Error("Outside main imported");');
    host = await ExtensionHost.open([root], registry, manifestContext);
    expect(host.failures[0].error).toContain('outside its directory');
  });
});
