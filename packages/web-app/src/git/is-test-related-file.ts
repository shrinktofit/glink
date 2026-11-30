const lockFileNames = new Set([
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'composer.lock',
  'deno.lock',
  'flake.lock',
  'gemfile.lock',
  'go.sum',
  'gradle.lockfile',
  'mix.lock',
  'npm-shrinkwrap.json',
  'package-lock.json',
  'packages.lock.json',
  'pipfile.lock',
  'pnpm-lock.yaml',
  'podfile.lock',
  'poetry.lock',
  'pubspec.lock',
  'uv.lock',
  'yarn.lock',
]);
const generatedDirectories = new Set(['__generated__', '_generated', 'generated']);
const generatedFilePattern
  = /(\.generated\.|\.gen\.|\.g\.dart$|\.pb\.go$|_pb2(_grpc)?\.py$|\.pb\.(cc|h)$|\.min\.(js|css)$|\.(js|css)\.map$)/;
const mockDirectories = new Set([
  '__fixtures__',
  '__mocks__',
  '__snapshots__',
  'fakes',
  'fixture',
  'fixtures',
  'mock',
  'mocks',
  'stubs',
  'testdata',
]);
const mockFilePattern = /(\.snap$|\.(mocks?|fixtures?|stubs?|fakes?)\.[^.]+$)/i;
const mockFilePrefix = /^([Mm]ocks?|[Ff]ixtures?|[Ss]tubs?|[Ff]akes?)([-_.A-Z]|$)/;
const testDirectories = new Set([
  '__tests__',
  '__test__',
  'cypress',
  'e2e',
  'evals',
  'spec',
  'specs',
  'test',
  'tests',
]);
const testFilePattern
  = /(\.(test|spec|e2e|eval|stories)\.[^.]+$|_(test|spec)\.[^.]+$|^test_.+\.py$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$)/i;
const testClassPattern = /(Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)$/;

/** Match T3 Code's Hide tests rules, including mocks and generated-file precedence. */
export function isTestRelatedFile(path: string): boolean {
  const segments = path.replaceAll('\\', '/').split('/');
  const name = segments.at(-1)!;
  const directories = segments.slice(0, -1).map((segment) => segment.toLowerCase());

  if (lockFileNames.has(name.toLowerCase()) || generatedFilePattern.test(name)
    || directories.some((directory) => generatedDirectories.has(directory))) {
    return false;
  }

  return mockFilePattern.test(name) || mockFilePrefix.test(name)
    || directories.some((directory) => mockDirectories.has(directory))
    || testFilePattern.test(name) || testClassPattern.test(name)
    || directories.some((directory) => testDirectories.has(directory));
}
