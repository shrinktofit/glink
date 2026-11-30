import { describe, expect, it } from 'vitest';
import { isTestRelatedFile } from '../src/git/is-test-related-file.ts';

describe('T3-compatible Hide tests matching', () => {
  it.each([
    'src/button.test.ts',
    'src/button.spec.tsx',
    'src/browser.e2e.ts',
    'src/quality.eval.json',
    'src/button.stories.tsx',
    'src/server_test.go',
    'src/server_spec.rb',
    'src/test_server.py',
    'conftest.py',
    'vitest.setup.ts',
    'jest.setup.js',
    'src/ServerTest.java',
    'src/ServerTests.cs',
    'src/ServerSpec.kt',
    '__tests__/helper.ts',
    '__test__/data.json',
    'cypress/support.ts',
    'e2e/playwright.config.ts',
    'evals/answers.json',
    'spec/example.rb',
    'specs/example.rb',
    'test/config.json',
    'tests/README.md',
    'TESTS/helpers.ts',
    'src\\tests\\helpers.ts',
    'src/button.TEST.TS',
    '__fixtures__/data.json',
    '__mocks__/service.ts',
    '__snapshots__/button.ts.snap',
    'testdata/input.json',
    'src/network.mocks.ts',
    'src/page.fixture.json',
    'src/network.stub.ts',
    'src/network.fake.ts',
    'src/mockData.ts',
    'src/MockService.cs',
    'src/fixture-data.json',
    'dist/button.test.ts',
  ])('recognizes test-related path %s', (path) => {
    /// @case A changed path uses a testing, story, mock or fixture convention supported by T3.
    /// @expect The Hide tests filter hides it, regardless of its contents or change type.
    expect(isTestRelatedFile(path)).toBe(true);
  });

  it.each([
    'src/server.ts',
    'src/test.ts',
    'src/setupTests.ts',
    'src/button.test.d.ts',
    'src/test-utils.ts',
    'src/contest.ts',
    'src/mockery.ts',
    'src/MOCKDATA.ts',
    'src/SERVERTESTS.CS',
    'tests/pnpm-lock.yaml',
    'tests/PNPM-LOCK.YAML',
    'tests/client.generated.ts',
    'tests/client.gen.ts',
    'tests/client.g.dart',
    'tests/client.pb.go',
    'tests/client_pb2.py',
    'tests/client_pb2_grpc.py',
    'tests/client.pb.cc',
    'tests/client.min.js',
    'tests/client.css.map',
    '__generated__/button.test.ts',
    '_generated/button.test.ts',
    'GENERATED/button.test.ts',
    'fixtures/client.generated.ts',
  ])('keeps non-test or generated path %s', (path) => {
    /// @case A path resembles a test name or matches T3's higher-priority generated category.
    /// @expect Preserve T3's exact name boundaries, case rules and generated-file precedence.
    expect(isTestRelatedFile(path)).toBe(false);
  });
});
