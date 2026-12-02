import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GitOperationAction,
  type FileDiffResponse,
  type GitOperation,
  type GitOperationEvent,
  type GitOperationResult,
  type WorktreeStatus,
} from '@glink/protocol/git';
import { createTestGitHostingService, createTestGitRequestHandler } from './fixtures/http-api.ts';

const execute = promisify(execFile);

describe('Conflict resolution over HTTP', { timeout: 20000 }, () => {
  const prefix = join(tmpdir(), 'glink-conflict-test-');
  const hosting = createTestGitHostingService();
  const server = createServer(createTestGitRequestHandler(hosting));
  let directory: string;
  let repoPath: string;
  let origin: string;

  async function git(...args: string[]) {
    const { stdout } = await execute('git', ['-C', repoPath, ...args], { windowsHide: true });
    return stdout.trimEnd();
  }

  async function status(): Promise<WorktreeStatus> {
    const response = await fetch(`${origin}/api/git/status?${new URLSearchParams({ repoPath })}`);
    expect(response.status).toBe(200);
    return response.json();
  }

  async function diff(): Promise<FileDiffResponse> {
    const query = new URLSearchParams({ repoPath, path: 'file.txt', staged: 'false' });
    const response = await fetch(`${origin}/api/git/diff?${query}`);
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  }

  function post(input: object) {
    return fetch(`${origin}/api/git/conflict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, path: 'file.txt', ...input }),
    });
  }

  async function operate(
    operation: GitOperation,
    editMessage?: (message: string) => string | undefined,
    action = GitOperationAction.continue,
  ) {
    const response = await fetch(`${origin}/api/git/operation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repoPath,
        kind: operation.kind,
        action,
        fingerprint: operation.fingerprint,
      }),
    });
    expect(response.status).toBe(200);
    let result: GitOperationResult | undefined;
    let buffer = '';
    const decoder = new TextDecoder();
    const reader = response.body!.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const event = JSON.parse(buffer.slice(0, index)) as GitOperationEvent;
        buffer = buffer.slice(index + 1);
        if ('edit' in event) {
          const message = editMessage ? editMessage(event.edit.message) : event.edit.message;
          const submitted = await fetch(`${origin}/api/git/operation-message`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: event.edit.id, message, cancel: message === undefined }),
          });
          expect(submitted.status).toBe(200);
        } else if ('result' in event) {
          result = event.result;
        } else if ('error' in event) {
          throw new Error(event.error);
        }
      }
    }
    expect(result).toBeDefined();
    return result!;
  }

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address.');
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
    await git('config', 'rerere.enabled', 'false');
    const hooks = join(directory, 'hooks');
    await mkdir(hooks);
    await git('config', 'core.hooksPath', hooks);
    await writeFile(join(repoPath, 'file.txt'), 'base\n');
    await git('add', '--all');
    await git('commit', '-m', 'Base');
    await git('switch', '-c', 'feature');
    await writeFile(join(repoPath, 'file.txt'), 'incoming\n');
    await git('commit', '-am', 'Incoming');
    await git('switch', 'main');
    await writeFile(join(repoPath, 'file.txt'), 'current\n');
    await git('commit', '-am', 'Current');
    await expect(git('merge', '--no-edit', 'feature')).rejects.toMatchObject({ code: 1 });
  });

  afterEach(async () => {
    if (!isAbsolute(directory) || !directory.startsWith(prefix)) {
      throw new Error('Unexpected temporary path.');
    }
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((fulfill, reject) => server.close((error) =>
      error ? reject(error) : fulfill()));
    hosting.close();
  });

  it('distinguishes unresolved, saved and staged resolutions', async () => {
    /// @case A merge conflict is edited and saved before being explicitly marked resolved.
    /// @expect Expose all three index versions, preserve unmerged entries on save, and stage only
    /// on request.
    const before = await status();
    expect(before.operation).toMatchObject({
      kind: 'merge',
      pause: 'conflicts',
      canContinue: false,
    });
    expect(before.unstaged[0].conflict?.code).toBe('UU');
    const initial = await diff();
    expect(initial.conflict?.unmodifiedMergeResult).toBe(true);
    expect(initial.conflict).toMatchObject({
      base: 'base\n',
      current: 'current\n',
      incoming: 'incoming\n',
      text: true,
    });
    const saved = await post({
      fingerprint: initial.conflict!.fingerprint,
      content: 'combined\n',
      stage: false,
    });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await git('ls-files', '--unmerged')).not.toBe('');
    const edited = await diff();
    expect(edited.conflict?.unmodifiedMergeResult).toBe(false);
    const staged = await post({
      fingerprint: edited.conflict!.fingerprint,
      content: 'combined\n',
      stage: true,
    });
    expect(staged.status, await staged.clone().text()).toBe(200);
    expect(await git('ls-files', '--unmerged')).toBe('');
    expect(await git('show', ':file.txt')).toBe('combined');
    expect((await status()).operation).toMatchObject({ kind: 'merge', canContinue: true });
  });

  it('rejects a stale save without overwriting an external edit', async () => {
    /// @case Another editor changes the working file after Glink loaded its conflict versions.
    /// @expect Reject the stale resolution and preserve the external file and index.
    const initial = await diff();
    await writeFile(join(repoPath, 'file.txt'), 'external edit\n');
    const response = await post({
      fingerprint: initial.conflict!.fingerprint,
      content: 'overwrite\n',
      stage: true,
    });
    expect(response.status).toBe(409);
    expect(await readFile(join(repoPath, 'file.txt'), 'utf8')).toBe('external edit\n');
    expect(await git('ls-files', '--unmerged')).not.toBe('');
  });

  it('keeps unresolved conflicts out of generic bulk staging', async () => {
    /// @case Stage all while one conflicted file and one ordinary source file have modifications.
    /// @expect Stage the ordinary file while preserving the unresolved index stages.
    await writeFile(join(repoPath, 'other.txt'), 'ordinary\n');
    const response = await fetch(`${origin}/api/git/index-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, action: 'stage' }),
    });
    expect(response.status).toBe(200);
    expect(await git('ls-files', '--unmerged')).not.toBe('');
    expect(await git('show', ':other.txt')).toBe('ordinary');
  });

  it('continues a merge through the application message editor', async () => {
    /// @case Resolve a merge and edit the message Git requests while continuing.
    /// @expect Finish the merge with two parents and the reviewed message, without a terminal
    /// editor.
    const conflict = (await diff()).conflict!;
    const staged = await post({
      fingerprint: conflict.fingerprint,
      content: 'combined\n',
      stage: true,
    });
    expect(staged.status).toBe(200);
    const operation = (await status()).operation!;
    let messageRequested = false;
    const result = await operate(operation, (message) => {
      messageRequested = true;
      return message.replace('Merge branch', 'Reviewed merge branch');
    });
    expect(result.error).toBeUndefined();
    expect(messageRequested).toBe(true);
    expect(result.status.operation).toBeUndefined();
    expect((await git('show', '-s', '--format=%P', 'HEAD')).split(' ')).toHaveLength(2);
    expect(await git('log', '-1', '--format=%B')).toContain('Reviewed merge branch');
  });

  it('reports the next rebase conflict as a paused operation', async () => {
    /// @case Continue after resolving the first of two conflicting commits in a rebase.
    /// @expect Preserve the new conflict and report progress at the next commit without a generic
    /// failure.
    await git('merge', '--abort');
    await git('switch', 'feature');
    await writeFile(join(repoPath, 'next.txt'), 'feature next\n');
    await git('add', '--all');
    await git('commit', '-m', 'Second feature change');
    await git('switch', 'main');
    await writeFile(join(repoPath, 'next.txt'), 'main next\n');
    await git('add', '--all');
    await git('commit', '-m', 'Main next change');
    await git('switch', 'feature');
    await expect(git('rebase', 'main')).rejects.toMatchObject({ code: 1 });
    const before = await status();
    expect(before.operation).toMatchObject({ kind: 'rebase', completed: 0, total: 2 });
    const conflict = (await diff()).conflict!;
    const staged = await post({
      fingerprint: conflict.fingerprint,
      content: 'combined\n',
      stage: true,
    });
    expect(staged.status).toBe(200);
    const result = await operate((await status()).operation!);
    expect(result.error).toBeUndefined();
    expect(result.status.operation).toMatchObject({
      kind: 'rebase',
      pause: 'conflicts',
      completed: 1,
      total: 2,
    });
    expect(result.status.unstaged.map((file) => file.path)).toContain('next.txt');
  });

  it('continues a clean interactive edit stop without changes', async () => {
    /// @case An interactive rebase stops at edit while both index and worktree are clean.
    /// @expect Recognize edit, allow continuing, and restore the original branch when finished.
    await git('merge', '--abort');
    await git('switch', 'feature');
    const sequence = join(directory, 'edit-sequence.ts');
    await writeFile(sequence, 'import { readFileSync, writeFileSync } from \'node:fs\';\n'
    + 'const path = process.argv[2];\n'
    + 'writeFileSync(path, readFileSync(path, \'utf8\').replace(/^pick /m, \'edit \'));\n');
    await execute('git', [
      '-C',
      repoPath,
      'rebase',
      '--interactive',
      'HEAD^',
    ], {
      windowsHide: true,
      env: { ...process.env, GIT_SEQUENCE_EDITOR: `node "${sequence.replaceAll('\\', '/')}"` },
    });
    const before = await status();
    expect(before.staged).toEqual([]);
    expect(before.unstaged).toEqual([]);
    expect(before.operation).toMatchObject({
      kind: 'rebase',
      pause: 'edit',
      canContinue: true,
      completed: 0,
      total: 1,
    });
    const result = await operate(before.operation!);
    expect(result.error).toBeUndefined();
    expect(result.status.operation).toBeUndefined();
    expect(result.status.branch).toBe('feature');
  });

  it('keeps merge state when commit-message editing is cancelled', async () => {
    /// @case Cancel the message editor after resolving and staging the merge.
    /// @expect Preserve HEAD and the resolved index, allowing the operation to be retried.
    const conflict = (await diff()).conflict!;
    await post({ fingerprint: conflict.fingerprint, content: 'combined\n', stage: true });
    const before = await status();
    const result = await operate(before.operation!, () => undefined);
    expect(result.error).toBeTruthy();
    expect(result.status.head).toBe(before.head);
    expect(result.status.operation?.kind).toBe('merge');
    expect(await git('show', ':file.txt')).toBe('combined');
  });

  it('refuses to stage unresolved conflict markers', async () => {
    /// @case A client tries either resolution staging or ordinary staging with markers intact.
    /// @expect Reject both requests and retain unmerged index entries.
    const conflict = (await diff()).conflict!;
    const resolution = await post({
      fingerprint: conflict.fingerprint,
      content: conflict.result,
      stage: true,
    });
    expect(resolution.status).toBe(409);
    const ordinary = await fetch(`${origin}/api/git/index`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath, path: 'file.txt', action: 'stage' }),
    });
    expect(ordinary.status).toBe(409);
    expect(await git('ls-files', '--unmerged')).not.toBe('');
  });

  it('can accept deletion in a modify/delete conflict', async () => {
    /// @case The incoming branch deletes a file that HEAD modified.
    /// @expect Expose the missing version and stage a deletion only on explicit choice.
    await git('merge', '--abort');
    await git('switch', 'feature');
    await git('rm', 'file.txt');
    await git('commit', '-m', 'Delete incoming file');
    await git('switch', 'main');
    await expect(git('merge', '--no-edit', 'feature')).rejects.toMatchObject({ code: 1 });
    const conflict = (await diff()).conflict!;
    expect(conflict.versions.incoming).toBeUndefined();
    const response = await post({
      fingerprint: conflict.fingerprint,
      choice: 'delete',
      stage: true,
    });
    expect(response.status).toBe(200);
    expect(await git('ls-files', '--unmerged')).toBe('');
    await expect(readFile(join(repoPath, 'file.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('accepts a binary version without decoding or rewriting it', async () => {
    /// @case Both branches modify a binary file.
    /// @expect Disable text editing and preserve the exact selected blob when resolving.
    await git('merge', '--abort');
    const base = await git('merge-base', 'main', 'feature');
    await git('switch', '-c', 'binary/base', base);
    await writeFile(join(repoPath, 'file.txt'), Buffer.from([0, 1, 2]));
    await git('commit', '-am', 'Binary base');
    await git('switch', '-c', 'binary/incoming');
    const incoming = Buffer.from([
      0,
      255,
      32,
      13,
      10,
    ]);
    await writeFile(join(repoPath, 'file.txt'), incoming);
    await git('commit', '-am', 'Incoming binary');
    await git('switch', 'binary/base');
    await writeFile(join(repoPath, 'file.txt'), Buffer.from([0, 3, 4]));
    await git('commit', '-am', 'Current binary');
    await expect(git('merge', '--no-edit', 'binary/incoming')).rejects.toMatchObject({ code: 1 });
    const conflict = (await diff()).conflict!;
    expect(conflict.text).toBe(false);
    const response = await post({
      fingerprint: conflict.fingerprint,
      choice: 'incoming',
      stage: true,
    });
    expect(response.status).toBe(200);
    expect(await readFile(join(repoPath, 'file.txt'))).toEqual(incoming);
    expect(await git('ls-files', '--unmerged')).toBe('');
  });

  it('recognizes and aborts a no-commit cherry-pick sequence', async () => {
    /// @case Git stops a no-commit multi-commit cherry-pick at a conflict.
    /// @expect Recognize the sequencer even without CHERRY_PICK_HEAD and let Git abort it.
    await git('merge', '--abort');
    await git('switch', 'feature');
    const first = await git('rev-parse', 'HEAD');
    await writeFile(join(repoPath, 'extra.txt'), 'extra\n');
    await git('add', '--all');
    await git('commit', '-m', 'Second change');
    const second = await git('rev-parse', 'HEAD');
    await git('switch', 'main');
    const head = await git('rev-parse', 'HEAD');
    await expect(git('cherry-pick', '--no-commit', first, second))
      .rejects.toMatchObject({ code: 1 });
    const before = await status();
    expect(before.operation?.kind).toBe('cherry-pick');
    const result = await operate(before.operation!, undefined, GitOperationAction.abort);
    expect(result.error).toBeUndefined();
    expect(result.status.operation).toBeUndefined();
    expect(result.status.head).toBe(head);
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('continues a merge without staging unrelated working changes', async () => {
    /// @case Resolve a merge while an unrelated tracked file has unstaged edits.
    /// @expect Let Git commit the merge index without requiring or including those edits.
    await git('merge', '--abort');
    await writeFile(join(repoPath, 'other.txt'), 'original\n');
    await git('add', '--all');
    await git('commit', '-m', 'Track an unrelated file');
    await expect(git('merge', '--no-edit', 'feature')).rejects.toMatchObject({ code: 1 });
    await writeFile(join(repoPath, 'other.txt'), 'local edit\n');
    const conflict = (await diff()).conflict!;
    await post({ fingerprint: conflict.fingerprint, content: 'combined\n', stage: true });
    const before = await status();
    expect(before.operation?.canContinue).toBe(true);
    const result = await operate(before.operation!);
    expect(result.error).toBeUndefined();
    expect(result.status.operation).toBeUndefined();
    expect(await git('show', 'HEAD:other.txt')).toBe('original');
    expect(await readFile(join(repoPath, 'other.txt'), 'utf8')).toBe('local edit\n');
    expect(result.status.unstaged.map((file) => file.path)).toEqual(['other.txt']);
  });
});
