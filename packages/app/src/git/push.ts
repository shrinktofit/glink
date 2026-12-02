import {
  GitPushUpdateKind,
  type GitPushInput,
  type GitPushOptions,
  type GitPushResult,
  type GitPushTarget,
  type GitPushUpdate,
} from '@glink/protocol/git';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';

export async function readPushOptions(
  repoPath: string, branch: string, signal?: AbortSignal,
): Promise<GitPushOptions> {
  await runGit(repoPath, ['check-ref-format', `refs/heads/${branch}`], { signal });
  const [names, refs] = await Promise.all([
    runGit(repoPath, ['remote'], { signal }),
    runGit(repoPath, [
      'for-each-ref',
      '--format=%(refname)%00%(push)%00%(push:remotename)%00%(push:remoteref)'
      + '%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
      '--',
      `refs/heads/${branch}`,
    ], { signal }),
  ]);
  const entry = refs.split('\n').map((line) => line.split('\0'))
    .find(([ref]) => ref === `refs/heads/${branch}`);
  if (!entry) {
    throw new Error(`Local branch does not exist: ${branch}`);
  }
  const [
    , pushRef,
    pushRemote,
    pushBranch,
    upstreamRef,
    upstreamRemote,
    upstreamBranch,
  ] = entry;
  const remotes = await Promise.all(names.trim().split('\n').filter(Boolean).map(async (name) => ({
    name,
    pushUrls: (await runGit(repoPath, [
      'remote',
      'get-url',
      '--push',
      '--all',
      name,
    ], { signal }))
      .trim().split('\n'),
  })));
  const defaultRemote = remotes.some((remote) => remote.name === pushRemote)
    ? pushRemote
    : remotes.length === 1 ? remotes[0].name : undefined;
  const destination = pushBranch || (pushRef && pushRef === upstreamRef ? upstreamBranch : '');
  return {
    remotes,
    defaultRemote,
    defaultBranch: destination.startsWith('refs/heads/')
      ? destination.slice('refs/heads/'.length)
      : branch,
    upstream: upstreamRemote && upstreamBranch.startsWith('refs/heads/')
      ? { remote: upstreamRemote, branch: upstreamBranch.slice('refs/heads/'.length) }
      : undefined,
  };
}

export async function previewPush(
  repoPath: string, target: GitPushTarget, signal?: AbortSignal,
): Promise<GitPushResult> {
  const commit = await checkPushTarget(repoPath, target, signal);
  const output = await runGit(repoPath, pushArguments(target, { preview: true }), { signal });
  const updates: GitPushUpdate[] = [];
  for (const { update, range } of parsePushUpdates(output, target)) {
    if (range) {
      update.commits = Number((await runGit(repoPath, ['rev-list', '--count', range], { signal }))
        .trim());
    }
    updates.push(update);
  }
  return { commit, updates };
}

export function pushBranch(
  repoPath: string, input: GitPushInput, onProgress: (progress: string) => void,
): Promise<GitPushResult> {
  return withGitReferences(repoPath, async () => {
    const commit = await checkPushTarget(repoPath, input);
    if (commit !== input.expectedCommit) {
      throw new Error('Local branch changed. Check the push again before confirming.');
    }
    const output = await runGit(repoPath, pushArguments(input, {
      preview: false,
      setUpstream: input.setUpstream,
    }), { onProgress });
    return { commit, updates: parsePushUpdates(output, input).map(({ update }) => update) };
  });
}

async function checkPushTarget(repoPath: string, target: GitPushTarget, signal?: AbortSignal) {
  await Promise.all([
    runGit(repoPath, ['check-ref-format', `refs/heads/${target.branch}`], { signal }),
    runGit(repoPath, ['check-ref-format', `refs/heads/${target.remoteBranch}`], { signal }),
  ]);
  const remotes = (await runGit(repoPath, ['remote'], { signal })).trim().split('\n');
  if (!remotes.includes(target.remote)) {
    throw new Error(`Remote does not exist: ${target.remote}`);
  }
  return (await runGit(repoPath, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `refs/heads/${target.branch}^{commit}`,
  ], { signal })).trim();
}

function pushArguments(
  target: GitPushTarget, options: { preview: boolean; setUpstream?: boolean },
) {
  // An explicit branch push must not inherit mirror, tag, or submodule pushes from config.
  return [
    '-c',
    'push.autoSetupRemote=false',
    '-c',
    `remote.${target.remote}.mirror=false`,
    'push',
    '--porcelain',
    '--no-force',
    '--no-mirror',
    '--no-follow-tags',
    '--recurse-submodules=no',
    ...(options.preview ? ['--dry-run'] : ['--progress']),
    ...(options.setUpstream ? ['--set-upstream'] : []),
    '--',
    target.remote,
    `refs/heads/${target.branch}:refs/heads/${target.remoteBranch}`,
  ];
}

function parsePushUpdates(output: string, target: GitPushTarget) {
  const updates: Array<{ update: GitPushUpdate; range?: string }> = [];
  let url = '';
  for (const line of output.split('\n')) {
    if (line.startsWith('To ')) {
      url = line.slice(3).trim();
      continue;
    }
    const [flag, refs, summary] = line.split('\t');
    if (refs !== `refs/heads/${target.branch}:refs/heads/${target.remoteBranch}`) {
      continue;
    }
    const kind = flag === '*'
      ? GitPushUpdateKind.create
      : flag === ' '
        ? GitPushUpdateKind.fastForward
        : flag === '=' ? GitPushUpdateKind.upToDate : undefined;
    if (!kind) {
      throw new Error(`Unexpected push result: ${line}`);
    }
    updates.push({
      update: { url, kind },
      range: kind === GitPushUpdateKind.fastForward && /^[a-f0-9]+\.\.[a-f0-9]+$/u.test(summary)
        ? summary
        : undefined,
    });
  }
  if (!updates.length) {
    throw new Error(`Git did not report the branch push result.\n${output}`);
  }
  return updates;
}
