import { isAbsolute } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export interface ParsedGitOriginURL {
  readonly raw: string;
  readonly url: URL;
}

/** Converts address syntax only; hosting-specific paths and web URLs belong to extensions. */
export function parseGitOriginURL(origin: string): ParsedGitOriginURL | undefined {
  if (!origin || /^[a-z\d_+.-]+::/i.test(origin)) {
    return undefined;
  }
  try {
    if (isAbsolute(origin) || (process.platform === 'win32' && /^[a-z]:/i.test(origin))) {
      return { raw: origin, url: pathToFileURL(origin) };
    }
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(origin)) {
      return { raw: origin, url: new URL(origin) };
    }
    const scp = /^(?:(?<user>[^/@:\s]+)@)?(?<host>\[[^\]]+\]|[^/\\:@\s]+):(?<path>.+)$/.exec(origin)?.groups;
    if (scp) {
      const url = new URL(`ssh://${scp.host}/`);
      if (scp.user) {
        url.username = scp.user;
      }
      // SCP paths are literal filenames, not already percent-encoded URL paths.
      url.pathname = scp.path.split('/').map(encodeURIComponent).join('/');
      return { raw: origin, url };
    }
    return { raw: origin, url: pathToFileURL(origin) };
  } catch (error) {
    if (error instanceof TypeError || error instanceof URIError) {
      return undefined;
    }
    throw error;
  }
}
