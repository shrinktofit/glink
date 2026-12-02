import type {
  GitCheckoutBranchInput,
  GitCreateBranchInput,
  GitCreateBranchResult,
} from '@glink/protocol/git';
import { checkoutWithProtection } from './checkout.ts';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';

async function checkBranchName(repoPath: string, name: string) {
  if (name.startsWith('-') || name === 'HEAD') {
    throw new Error('Invalid branch name.');
  }
  await runGit(repoPath, ['check-ref-format', `refs/heads/${name}`]);
}

export async function checkoutBranch(repoPath: string, input: GitCheckoutBranchInput) {
  await checkBranchName(repoPath, input.branch);
  return checkoutWithProtection(repoPath, input, async () => {
    const tip = (await runGit(repoPath, [
      'rev-parse',
      '--verify',
      '--end-of-options',
      `refs/heads/${input.branch}^{commit}`,
    ])).trim();
    if (tip !== input.target) {
      throw new Error('The branch moved. Check the checkout again.');
    }
    await runGit(repoPath, [
      'switch',
      '--no-guess',
      '--no-recurse-submodules',
      '--no-overwrite-ignore',
      '--',
      input.branch,
    ]);
  });
}

export async function createBranch(
  repoPath: string, input: GitCreateBranchInput,
): Promise<GitCreateBranchResult> {
  await checkBranchName(repoPath, input.name);
  if (!input.checkout) {
    return withGitReferences(repoPath, async () => {
      await runGit(repoPath, [
        'branch',
        '--',
        input.name,
        input.target,
      ]);
      return { name: input.name };
    });
  }
  if (!input.expected) {
    throw new Error('Checkout requires the expected HEAD state.');
  }
  const checkout = await checkoutWithProtection(repoPath, {
    target: input.target,
    expected: input.expected,
    backupBranch: input.backupBranch,
  }, () => runGit(repoPath, [
    'switch',
    '--no-recurse-submodules',
    '--no-overwrite-ignore',
    '--create',
    input.name,
    input.target,
  ]));
  return { name: input.name, checkout };
}
