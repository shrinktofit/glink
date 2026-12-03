import { HTTPException } from 'hono/http-exception';
import {
  GitDiffType,
  type GitOperationEvent,
  type GitOperationResult,
  type GitSquashInput,
  type GitSquashPlan,
  type GitSquashTarget,
} from '@glink/protocol/git';
import { readHistoryState, checkHistoryExpectation } from './history-state.ts';
import { withGitIndex } from './index-queue.ts';
import { withGitReferences } from './reference-queue.ts';
import { runGit } from './run-git.ts';
import { readWorktreeStatus } from './worktree.ts';

async function inspectSquash(repoPath: string, input: GitSquashTarget, signal?: AbortSignal) {
  const selected = new Set(input.commits);
  if (selected.size !== input.commits.length) {
    throw new HTTPException(409, { message: 'Each commit may only be selected once.' });
  }
  const state = await readHistoryState(repoPath, signal);
  if (state.changes.staged.length
    || state.changes.unstaged.some((file) => file.type !== GitDiffType.untracked)) {
    throw new HTTPException(409, { message: 'Squash requires a clean index and tracked files.' });
  }
  const records = (await runGit(repoPath, [
    'log',
    '-z',
    '--no-walk=unsorted',
    '--format=%H%x00%P%x00%B',
    '--stdin',
    '--',
  ], { input: `${input.commits.join('\n')}\n`, signal })).split('\0');
  const commits = new Map<string, {
    sha: string;
    parents: string[];
    subject: string;
    message: string;
  }>();
  for (let index = 0; index < records.length - 1; index += 3) {
    const message = records[index + 2].trimEnd();
    commits.set(records[index], {
      sha: records[index],
      parents: records[index + 1].split(' ').filter(Boolean),
      subject: message.split('\n')[0],
      message,
    });
  }
  const oldest = [...commits.values()].filter((commit) => !selected.has(commit.parents[0]));
  if (commits.size !== selected.size || input.commits.some((sha) => !commits.has(sha))
    || oldest.length !== 1 || [...commits.values()].some((commit) => commit.parents.length > 1)) {
    throw new HTTPException(409, {
      message: 'Select consecutive, non-merge commits on the current HEAD history.',
    });
  }
  try {
    await runGit(repoPath, [
      'merge-base',
      '--is-ancestor',
      oldest[0].sha,
      state.current.head!,
    ], { signal });
  } catch (error: unknown) {
    if ((error as { code?: number }).code !== 1) {
      throw error;
    }
    throw new HTTPException(409, { message: 'The selected commits are not ancestors of HEAD.' });
  }
  const base = oldest[0].parents[0];
  if (!base && (await runGit(repoPath, [
    'rev-parse',
    '--is-shallow-repository',
  ], { signal })).trim() === 'true') {
    throw new HTTPException(409, {
      message: 'Squashing a root in a shallow repository requires fetching the full history first.',
    });
  }
  const history = (await runGit(repoPath, [
    'rev-list',
    '--reverse',
    '--topo-order',
    '--parents',
    base ? `${base}..${state.current.head}` : state.current.head!,
    '--',
  ], { signal })).trimEnd().split('\n').map((line) => line.split(' '));
  if (history.some((entry) => entry.length > 2)) {
    throw new HTTPException(409, {
      message: 'The history from the oldest selected commit to HEAD '
        + 'must not contain merge commits.',
    });
  }
  if (history.length < selected.size
    || history.slice(0, selected.size).some(([sha]) => !selected.has(sha))) {
    throw new HTTPException(409, { message: 'Select a consecutive parent-child commit range.' });
  }
  const ordered = history.slice(0, selected.size).map(([sha]) => commits.get(sha)!);
  const plan: GitSquashPlan = {
    current: state.current,
    fingerprint: state.fingerprint,
    commits: ordered.map(({ sha, subject, message }) => ({ sha, subject, message })),
    following: history.length - ordered.length,
    message: ordered.map((commit) => commit.message).join('\n\n'),
  };
  return { plan, base };
}

export async function prepareSquash(
  repoPath: string, input: GitSquashTarget, signal?: AbortSignal,
) {
  return (await inspectSquash(repoPath, input, signal)).plan;
}

export function squashCommits(
  repoPath: string, input: GitSquashInput, send: (event: GitOperationEvent) => void,
): Promise<GitOperationResult> {
  return withGitReferences(repoPath, () => withGitIndex(repoPath, async () => {
    const { plan, base } = await inspectSquash(repoPath, input);
    checkHistoryExpectation(plan, input);
    const first = plan.commits[0].sha;
    const last = plan.commits.at(-1)!.sha;
    const [tree, author, signing] = await Promise.all([
      runGit(repoPath, ['rev-parse', `${last}^{tree}`]),
      runGit(repoPath, [
        'show',
        '--no-patch',
        '--format=%an%x00%ae%x00%aI',
        first,
      ]),
      runGit(repoPath, [
        'config',
        '--type=bool',
        '--default=false',
        '--get',
        'commit.gpgsign',
      ]),
    ]);
    const [name, email, date] = author.trimEnd().split('\0');
    let failure: string | undefined;
    try {
      // Reuse the range's final tree verbatim, including an empty combined change.
      const combined = (await runGit(repoPath, [
        'commit-tree',
        tree.trim(),
        ...(base ? ['-p', base] : []),
        ...(signing.trim() === 'true' ? ['-S'] : []),
        '-F',
        '-',
      ], {
        input: `${input.message}\n`,
        env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
      })).trim();
      checkHistoryExpectation(await readHistoryState(repoPath), input);
      await runGit(repoPath, [
        'rebase',
        '--force-rebase',
        '--no-autostash',
        '--no-autosquash',
        '--no-update-refs',
        '--no-rebase-merges',
        '--no-fork-point',
        '--reapply-cherry-picks',
        '--keep-empty',
        '--empty=keep',
        '--onto',
        combined,
        last,
      ], {
        env: { GIT_EDITOR: 'true' },
        onProgress: (progress) => send({ progress }),
      });
    } catch (error: unknown) {
      failure = error instanceof Error ? error.message : String(error);
    }
    return { status: await readWorktreeStatus(repoPath), error: failure };
  }));
}
