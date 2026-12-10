import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import originalFs from 'original-fs';
import { z } from 'zod';
import { WorktreeDeletionState } from '@glink/protocol/git';
import {
  diskIdentity,
  pathIdentity,
  sameDiskIdentity,
  WorktreeRemovalError,
  type RemovalTarget,
} from '../git/worktree-removal.ts';
import { runGit } from '../git/run-git.ts';

const {
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} = originalFs.promises;
const identitySchema = z.object({ device: z.string(), file: z.string(), created: z.string() });
const recordSchema = z.object({
  version: z.literal(1),
  target: z.object({
    path: z.string(),
    state: z.enum(WorktreeDeletionState),
    main: z.boolean(),
    mainWorktreePath: z.string(),
    gitDir: z.string(),
    commonDir: z.string(),
    indexPath: z.string(),
    directory: identitySchema.optional(),
    gitDirectory: identitySchema,
    head: z.string().optional(),
    branch: z.string().optional(),
    survivingRefs: z.array(z.string()),
    detached: z.boolean(),
    changes: z.boolean(),
    repositoryDataOwner: z.string().optional(),
    submoduleParent: z.string().optional(),
    submoduleCommit: z.string().optional(),
  }),
});

/** Git can remove its registration even when Windows refuses the final directory removal. */
export class WorktreeDeletionJournal {
  constructor(home: string) {
    this._directory = join(home, 'worktree-deletions');
  }

  async begin(target: RemovalTarget) {
    if (target.state === WorktreeDeletionState.residue) {
      return;
    }
    await mkdir(this._directory, { recursive: true });
    const path = this._path(target.path);
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ version: 1, target }), { flag: 'wx' });
    await rename(temporary, path);
  }

  async residue(path: string): Promise<RemovalTarget | undefined> {
    let text: string;
    try {
      text = await readFile(this._path(path), 'utf8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
    const { target } = recordSchema.parse(JSON.parse(text));
    if (pathIdentity(path) !== pathIdentity(target.path)) {
      throw new WorktreeRemovalError('删除恢复记录的路径不匹配。');
    }
    try {
      await originalFs.promises.lstat(join(path, '.git'));
      // An initialized checkout must go through normal preflight, including its new identity.
      return undefined;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    const directory = await diskIdentity(path);
    if (directory && (!sameDiskIdentity(directory, target.directory)
      || (await readdir(path)).length)) {
      throw new WorktreeRemovalError(`删除后的目录已被替换或出现新内容，不能清理旧残留：${path}`);
    }
    if (target.state === WorktreeDeletionState.checkout) {
      const gitDirectory = await diskIdentity(target.gitDir);
      if (gitDirectory && !sameDiskIdentity(gitDirectory, target.gitDirectory)) {
        throw new WorktreeRemovalError(`删除后的 Git 数据目录已被替换：${target.gitDir}`);
      }
      if (gitDirectory && !(target.main && target.submoduleParent)
        && (await readdir(target.gitDir)).length) {
        throw new WorktreeRemovalError(`Git 数据仍存在但工作树入口已缺失，请先修复 Git 元数据：${path}`);
      }
      if (!target.main) {
        const listing = await runGit(target.commonDir, [
          'worktree',
          'list',
          '--porcelain',
          '-z',
        ]);
        if (listing.split('\0').some((field) => field.startsWith('worktree ')
          && pathIdentity(field.slice(9)) === pathIdentity(path))) {
          throw new WorktreeRemovalError(`Git 工作树注册仍然存在，请先修复 Git 元数据：${path}`);
        }
      }
    }
    return {
      ...target,
      state: WorktreeDeletionState.residue,
      directory,
      changes: false,
    };
  }

  async finish(path: string) {
    try {
      await unlink(this._path(path));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
  }

  private readonly _directory: string;

  private _path(path: string) {
    const key = createHash('sha256').update(pathIdentity(path)).digest('hex');
    return join(this._directory, `${key}.json`);
  }
}
