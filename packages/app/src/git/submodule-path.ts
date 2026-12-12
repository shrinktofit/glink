import { join } from 'node:path';
import originalFs from 'original-fs';

/** Automatic discovery stops at the first directory link, including a dangling one. */
export async function crossesDirectoryLink(root: string, gitPath: string) {
  let directory = root;
  for (const part of gitPath.split('/')) {
    directory = join(directory, part);
    try {
      if ((await originalFs.promises.lstat(directory)).isSymbolicLink()) {
        return true;
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // A missing directory can represent an uninitialized submodule.
        return false;
      }
      throw error;
    }
  }
  return false;
}
