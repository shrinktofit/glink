import { join } from 'node:path';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseGitOriginURL } from '../src/git-origin-url.ts';

describe('Git origin syntax conversion without hosting assumptions', () => {
  it.each([
    'https://user:secret@host:8443/team/repo.git/?key=value#section',
    'ssh://git@host:2222/project.git',
    'git://host/project.git',
    'ftp://host/project.git',
    'file:///tmp/project.git',
    'https://host/group/subgroup/repo.git',
  ])('preserves the original string and URL information: %s', (raw) => {
    /// @case An origin is already a URL, possibly with a single path segment or credentials.
    /// @expect Keep its protocol, port, path and .git suffix without inferring a web URL.
    expect(parseGitOriginURL(raw)).toEqual({ raw, url: new URL(raw) });
  });

  it.each([
    ['git@host:owner/repo.git', 'ssh://git@host/owner/repo.git'],
    ['host:project.git', 'ssh://host/project.git'],
    ['user@host:/srv/repo.git', 'ssh://user@host/srv/repo.git'],
    ['git@[::1]:owner/repo.git', 'ssh://git@[::1]/owner/repo.git'],
    ['git@host:owner/repo#copy.git', 'ssh://git@host/owner/repo%23copy.git'],
    ['git@host:owner/repo%20copy.git', 'ssh://git@host/owner/repo%2520copy.git'],
  ])('converts SCP syntax to an SSH URL: %s', (raw, expected) => {
    /// @case Git's SCP syntax supplies a user, host and repository path rather than a URL.
    /// @expect Preserve the raw input and path text, including characters special to URLs.
    expect(parseGitOriginURL(raw)).toEqual({ raw, url: new URL(expected) });
  });

  it.each([
    join(tmpdir(), 'repo #1.git'),
    '.',
    '../repo.git',
    './folder:repo.git',
    ...(process.platform === 'win32'
      ? [
        'C:/repos/project.git',
        'C:\\repos\\project.git',
        '\\\\server\\share\\project.git',
      ]
      : []),
  ])('converts a platform filesystem path to a file URL: %s', (raw) => {
    /// @case Origin is an absolute, relative, drive or UNC path on the current platform.
    /// @expect Use native file URL conversion, retaining .git and escaping filename characters.
    expect(parseGitOriginURL(raw)).toEqual({ raw, url: pathToFileURL(raw) });
  });

  it.each([
    'ext::ssh host git-upload-pack /repo.git',
    'hg::https://host/project',
    'codecommit::ap-northeast-1://MyRepo',
    'https://',
    'ssh://[invalid',
    '',
  ])('does not invent URLs for explicit remote helpers or malformed inputs: %s', (raw) => {
    /// @case Input uses the remote-helper :: syntax or cannot be parsed as its declared URL.
    /// @expect Return undefined instead of treating it as SCP syntax or a local path.
    expect(parseGitOriginURL(raw)).toBeUndefined();
  });
});
