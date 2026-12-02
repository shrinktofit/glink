import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GitReplayOperation,
  GitResetMode,
  type GitCheckoutPlan,
  type GitReplayEvent,
  type GitReplayPlan,
  type GitReplayTarget,
  type GitResetPlan,
} from '@glink/protocol/git';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execFileAsync = promisify(execFile);

describe('History actions over HTTP with disposable Git repositories', () => {
  const prefix = join(tmpdir(), 'glink-history-actions-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let origin: string;
  let initial: string;
  let first: string;
  let second: string;

  async function git(...args: string[]) {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  }

  function post(path: string, input: object) {
    return fetch(`${origin}/api/git/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, ...input }),
    });
  }

  async function checkoutPlan(target = second): Promise<GitCheckoutPlan> {
    const query = new URLSearchParams({ repoPath, target });
    const response = await fetch(`${origin}/api/git/checkout-plan?${query}`);
    expect(response.status).toBe(200);
    return response.json();
  }

  async function replayPlan(input: GitReplayTarget): Promise<GitReplayPlan> {
    const response = await post('replay/preview', input);
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  }

  async function replay(input: GitReplayTarget, plan: GitReplayPlan) {
    const response = await post('replay', {
      ...input,
      expected: plan.current,
      fingerprint: plan.fingerprint,
    });
    return (await response.text()).trim().split('\n')
      .map((line) => JSON.parse(line) as GitReplayEvent);
  }

  async function resetPlan(target = initial): Promise<GitResetPlan> {
    const query = new URLSearchParams({ repoPath, target });
    const response = await fetch(`${origin}/api/git/reset-plan?${query}`);
    expect(response.status).toBe(200);
    return response.json();
  }

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP server.');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    directory = await mkdtemp(prefix);
    repoPath = join(directory, 'repo');
    await mkdir(repoPath);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Glink Test');
    await git('config', 'user.email', 'test@glink.local');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await writeFile(join(repoPath, 'file.txt'), 'zero\n');
    await git('add', '--', 'file.txt');
    await git('commit', '-m', 'Initial');
    initial = await git('rev-parse', 'HEAD');
    await git('switch', '-c', 'feature/topic');
    await writeFile(join(repoPath, 'file.txt'), 'one\n');
    await git('commit', '-am', 'Feature one');
    first = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'file.txt'), 'two\n');
    await git('commit', '-am', 'Feature two');
    second = await git('rev-parse', 'HEAD');
    await git('switch', 'main');
  });

  afterEach(async () => {
    if (!isAbsolute(directory) || !directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary history-action path.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
  });

  it('switches an existing branch and preserves unrelated local edits', async () => {
    /// @case A branch switch changes file.txt while another file has local modifications.
    /// @expect Git switches the named branch without losing the unrelated local file.
    await writeFile(join(repoPath, 'untracked.txt'), 'keep\n');
    const plan = await checkoutPlan();
    const response = await post('checkout-branch', {
      branch: 'feature/topic',
      target: second,
      expected: plan.current,
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await git('symbolic-ref', '--short', 'HEAD')).toBe('feature/topic');
    expect(await readFile(join(repoPath, 'untracked.txt'), 'utf8')).toBe('keep\n');
  });

  it('refuses occupied branches and switches that overwrite local edits', async () => {
    /// @case A destination branch is checked out elsewhere, then a local edit blocks the switch.
    /// @expect Neither failure changes HEAD or overwrites local content.
    const linked = join(directory, 'linked');
    await git('worktree', 'add', linked, 'feature/topic');
    const plan = await checkoutPlan();
    const input = { branch: 'feature/topic', target: second, expected: plan.current };
    expect((await post('checkout-branch', input)).ok).toBe(false);
    await git('worktree', 'remove', linked);
    await writeFile(join(repoPath, 'file.txt'), 'local\n');
    expect((await post('checkout-branch', input)).ok).toBe(false);
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('local\n');
  });

  it('creates branches with optional checkout without replacing existing refs', async () => {
    /// @case Create a reference only, then create-and-switch, then reuse the existing name.
    /// @expect Only checkout moves HEAD, and duplicate names never reset existing refs.
    expect((await post('create-branch', {
      name: 'saved',
      target: second,
      checkout: false,
    })).ok).toBe(true);
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
    const plan = await checkoutPlan();
    expect((await post('create-branch', {
      name: 'work',
      target: second,
      checkout: true,
      expected: plan.current,
    })).ok).toBe(true);
    expect(await git('symbolic-ref', '--short', 'HEAD')).toBe('work');
    expect((await post('create-branch', {
      name: 'work',
      target: initial,
      checkout: false,
    })).ok).toBe(false);
    expect(await git('rev-parse', 'work')).toBe(second);
  });

  it('does not leave a new branch behind when create-and-switch conflicts', async () => {
    /// @case A local edit would be overwritten by the requested new branch checkout.
    /// @expect Git rejects the transactional switch and does not create the branch.
    await writeFile(join(repoPath, 'file.txt'), 'local\n');
    const plan = await checkoutPlan();
    expect((await post('create-branch', {
      name: 'blocked',
      target: second,
      checkout: true,
      expected: plan.current,
    })).ok).toBe(false);
    await expect(git('show-ref', '--verify', 'refs/heads/blocked')).rejects.toThrow();
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('local\n');
  });

  it('previews dependent cherry-picks without changing HEAD, files or the index', async () => {
    /// @case Two commits on the same line must be cherry-picked parent first.
    /// @expect Preview is non-mutating and execution creates both commits in the supplied order.
    const input: GitReplayTarget = {
      operation: GitReplayOperation.cherryPick,
      commits: [{ sha: first }, { sha: second }],
      commit: true,
    };
    const before = await git('status', '--porcelain');
    const plan = await replayPlan(input);
    expect(plan.canExecute, JSON.stringify(plan)).toBe(true);
    expect(await git('status', '--porcelain')).toBe(before);
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('zero\n');
    const events = await replay(input, plan);
    expect(events.at(-1), JSON.stringify(events)).toHaveProperty('result');
    expect(await git('log', '-2', '--format=%s')).toBe('Feature two\nFeature one');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('two\n');
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('reverts a multi-commit sequence newest first', async () => {
    /// @case HEAD includes two dependent commits and both are selected for revert.
    /// @expect Revert the child first and create ordinary revert commits on the attached branch.
    await git('switch', 'feature/topic');
    const input: GitReplayTarget = {
      operation: GitReplayOperation.revert,
      commits: [{ sha: second }, { sha: first }],
      commit: true,
    };
    const plan = await replayPlan(input);
    expect(plan.canExecute, JSON.stringify(plan)).toBe(true);
    const events = await replay(input, plan);
    expect(events.at(-1), JSON.stringify(events)).toHaveProperty('result');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('zero\n');
    expect(await git('log', '-2', '--format=%s'))
      .toBe('Revert "Feature one"\nRevert "Feature two"');
  });

  it.each([GitReplayOperation.cherryPick, GitReplayOperation.revert])(
    'leaves %s changes unstaged and preserves pre-existing staging', async (operation) => {
      /// @case A no-commit operation starts with unrelated staged and unstaged files.
      /// @expect Apply only the selected delta to the worktree; preserve the real index and HEAD.
      if (operation === GitReplayOperation.revert) {
        await git('switch', 'feature/topic');
      }
      await writeFile(join(repoPath, 'staged.txt'), 'staged\n');
      await git('add', '--', 'staged.txt');
      await writeFile(join(repoPath, 'loose.txt'), 'untracked\n');
      const staged = await git('diff', '--cached', '--binary');
      const head = await git('rev-parse', 'HEAD');
      const input: GitReplayTarget = {
        operation,
        commits: (operation === GitReplayOperation.cherryPick ? [first, second] : [second, first])
          .map((sha) => ({ sha })),
        commit: false,
      };
      const plan = await replayPlan(input);
      expect(plan.canExecute, JSON.stringify(plan)).toBe(true);
      expect(await git('diff', '--cached', '--binary')).toBe(staged);
      const events = await replay(input, plan);
      expect(events.at(-1), JSON.stringify(events)).toHaveProperty('result');
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect(await git('diff', '--cached', '--binary')).toBe(staged);
      expect(await git('diff', '--name-only')).toBe('file.txt');
      expect(await readFile(join(repoPath, 'file.txt'), 'utf8'))
        .toBe(operation === GitReplayOperation.cherryPick ? 'two\n' : 'zero\n');
    },
  );

  it('reports merge conflicts without leaving conflict markers or a sequencer', async () => {
    /// @case HEAD and the selected commit change the same line incompatibly.
    /// @expect Preview rejects the whole batch and execution does not modify the real worktree.
    await writeFile(join(repoPath, 'file.txt'), 'independent\n');
    await git('commit', '-am', 'Independent');
    const input: GitReplayTarget = {
      operation: GitReplayOperation.cherryPick,
      commits: [{ sha: first }],
      commit: false,
    };
    const plan = await replayPlan(input);
    expect(plan.canExecute).toBe(false);
    expect(plan.steps[0].conflicts).toContain('file.txt');
    expect((await replay(input, plan)).at(-1)).toHaveProperty('error');
    expect(await git('status', '--porcelain')).toBe('');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('independent\n');
  });

  it('requires a new confirmation when local changes change after preview', async () => {
    /// @case A no-commit preview succeeds, then the user edits another tracked file.
    /// @expect The stale fingerprint cannot apply anything or overwrite the new edit.
    const input: GitReplayTarget = {
      operation: GitReplayOperation.cherryPick,
      commits: [{ sha: first }],
      commit: false,
    };
    const plan = await replayPlan(input);
    await writeFile(join(repoPath, 'file.txt'), 'new local edit\n');
    expect((await replay(input, plan)).at(-1)).toHaveProperty('error');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('new local edit\n');
  });

  it('preserves partial staging and unrelated unstaged edits in the same file', async () => {
    /// @case No-commit cherry-pick targets a file with other staged and unstaged regions.
    /// @expect Keep the staged patch exactly and combine both unstaged changes in the worktree.
    const lines = Array.from({ length: 60 }, (_value, index) => `line ${index}`);
    await writeFile(join(repoPath, 'shared.txt'), lines.join('\n') + '\n');
    await git('add', '--', 'shared.txt');
    await git('commit', '-m', 'Shared base');
    const base = await git('rev-parse', 'HEAD');
    await git('switch', '-c', 'shared-feature');
    const incoming = [...lines];
    incoming[5] = 'incoming';
    await writeFile(join(repoPath, 'shared.txt'), incoming.join('\n') + '\n');
    await git('commit', '-am', 'Incoming');
    const source = await git('rev-parse', 'HEAD');
    await git('switch', '--detach', base);
    const local = [...lines];
    local[35] = 'staged';
    await writeFile(join(repoPath, 'shared.txt'), local.join('\n') + '\n');
    await git('add', '--', 'shared.txt');
    const staged = await git('diff', '--cached', '--binary');
    local[50] = 'unstaged';
    await writeFile(join(repoPath, 'shared.txt'), local.join('\n') + '\n');
    const input: GitReplayTarget = {
      operation: GitReplayOperation.cherryPick,
      commits: [{ sha: source }],
      commit: false,
    };
    const plan = await replayPlan(input);
    expect(plan.canExecute, JSON.stringify(plan)).toBe(true);
    expect((await replay(input, plan)).at(-1)).toHaveProperty('result');
    expect(await git('diff', '--cached', '--binary')).toBe(staged);
    const result = await readFile(join(repoPath, 'shared.txt'), 'utf8');
    expect(result).toContain('incoming');
    expect(result).toContain('staged');
    expect(result).toContain('unstaged');
  });

  it('requires an explicit mainline for merge commits', async () => {
    /// @case Cherry-pick a merge commit onto its first parent.
    /// @expect Reject missing mainline; selecting parent one applies the merge delta normally.
    await git('switch', '-c', 'merged');
    await git('merge', '--no-ff', 'feature/topic', '-m', 'Merged feature');
    const merged = await git('rev-parse', 'HEAD');
    await git('switch', 'main');
    const input: GitReplayTarget = {
      operation: GitReplayOperation.cherryPick,
      commits: [{ sha: merged }],
      commit: true,
    };
    expect((await replayPlan(input)).canExecute).toBe(false);
    input.commits[0].mainline = 1;
    const plan = await replayPlan(input);
    expect(plan.canExecute, JSON.stringify(plan)).toBe(true);
    expect((await replay(input, plan)).at(-1)).toHaveProperty('result');
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('two\n');
  });

  it('can reverse a root commit without committing or staging', async () => {
    /// @case HEAD is the root commit and its inverse is applied without a commit.
    /// @expect Use the empty Git tree as the inverse target, keeping HEAD and the index unchanged.
    const input: GitReplayTarget = {
      operation: GitReplayOperation.revert,
      commits: [{ sha: initial }],
      commit: false,
    };
    const plan = await replayPlan(input);
    expect(plan.canExecute, JSON.stringify(plan)).toBe(true);
    expect((await replay(input, plan)).at(-1)).toHaveProperty('result');
    expect(await git('rev-parse', 'HEAD')).toBe(initial);
    expect(await git('diff', '--cached', '--name-only')).toBe('');
    expect(await git('diff', '--name-status')).toBe('D\tfile.txt');
  });

  it('blocks no-commit gitlink changes without losing the submodule delta', async () => {
    /// @case The selected commit changes a submodule pointer and direct commit is off.
    /// @expect Explain the unsupported unstaged pointer state without switching child worktrees.
    await git('update-index', '--add', '--cacheinfo', `160000,${first},vendor/module`);
    await git('commit', '-m', 'Module base');
    const base = await git('rev-parse', 'HEAD');
    await git('switch', '-c', 'module-feature');
    await git('update-index', '--cacheinfo', `160000,${second},vendor/module`);
    await git('commit', '-m', 'Module update');
    const source = await git('rev-parse', 'HEAD');
    await git('switch', '--detach', base);
    const input: GitReplayTarget = {
      operation: GitReplayOperation.cherryPick,
      commits: [{ sha: source }],
      commit: false,
    };
    const plan = await replayPlan(input);
    expect(plan.canExecute).toBe(false);
    expect(plan.error).toContain('子模块指针');
    expect(await git('rev-parse', 'HEAD')).toBe(base);
  });

  it.each([GitResetMode.soft, GitResetMode.mixed, GitResetMode.hard])(
    'performs a %s reset on the current branch', async (mode) => {
      /// @case Reset a branch with two commits back to the initial commit.
      /// @expect Soft keeps staging, mixed keeps unstaged content, and hard restores tracked files.
      await git('switch', 'feature/topic');
      const plan = await resetPlan();
      const response = await post('reset', {
        target: initial,
        mode,
        expected: plan.current,
        fingerprint: plan.fingerprint,
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await git('symbolic-ref', '--short', 'HEAD')).toBe('feature/topic');
      expect(await git('rev-parse', 'HEAD')).toBe(initial);
      expect(await git('rev-parse', 'ORIG_HEAD')).toBe(second);
      expect(await readFile(join(repoPath, 'file.txt'), 'utf8'))
        .toBe(mode === GitResetMode.hard ? 'zero\n' : 'two\n');
      const staged = await git('diff', '--cached', '--name-only');
      expect(staged).toBe(mode === GitResetMode.soft ? 'file.txt' : '');
    },
  );

  it('does not reset a different HEAD or newly edited files after confirmation', async () => {
    /// @case HEAD or a tracked file changes after the reset dialog captured its state.
    /// @expect Even hard reset is rejected before deleting those new changes.
    await git('switch', 'feature/topic');
    const plan = await resetPlan();
    await writeFile(join(repoPath, 'file.txt'), 'keep latest edit\n');
    const response = await post('reset', {
      target: initial,
      mode: GitResetMode.hard,
      expected: plan.current,
      fingerprint: plan.fingerprint,
    });
    expect(response.ok).toBe(false);
    expect(await git('rev-parse', 'HEAD')).toBe(second);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('keep latest edit\n');
  });
});
