import appPath from 'app-path';
import { pathExists } from './path-exists.ts';

// Adapted from GitHub Desktop. See THIRD-PARTY-NOTICES.md.
export async function findVisualStudioCode() {
  const application = await appPath('com.microsoft.VSCode').catch((error: unknown) => {
    if (error instanceof Error && error.message === 'Couldn\'t find the app') {
      return undefined;
    }
    throw error;
  });
  return application && await pathExists(application) ? application : undefined;
}
