import { runGit } from './run-git.ts';
import {
  GitDiffType,
  type FileDiffResponse,
  type GitCommitDetail,
  type GitFileChange,
  type GitCommitFilesResponse,
  type GitCommitFileResponse,
} from '@glink/protocol/git';

export async function readCommitDetail(
  repoPath: string, sha: string, baseSha?: string, signal?: AbortSignal,
): Promise<GitCommitDetail> {
  const metadata = await runGit(repoPath, [
    'show',
    '-s',
    '--no-show-signature',
    '--format=%H%x00%P%x00%B%x00%an%x00%ae%x00%aI',
    sha,
  ], { signal });
  const [
    commitSha,
    parentText,
    message,
    author,
    authorEmail,
    date,
  ] = metadata.split('\0');
  const parents = parentText ? parentText.split(' ') : [];
  const base = baseSha ?? parents[0];
  const changes = await runGit(repoPath, [
    'diff-tree',
    '--no-commit-id',
    '--name-status',
    '--no-color',
    '-r',
    '-z',
    '-M',
    ...(base ? [base, commitSha] : ['--root', commitSha]),
  ], { signal });
  const fields = changes.split('\0');
  const files: GitFileChange[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const type = fields[index++][0] as GitDiffType;
    const path = fields[index++];
    if (type === GitDiffType.renamed || type === GitDiffType.copied) {
      files.push({ type, originalPath: path, path: fields[index++] });
    } else {
      files.push({ type, path });
    }
  }
  return {
    sha: commitSha,
    baseSha: base,
    parents,
    subject: message.split('\n')[0],
    message: message.trimEnd(),
    author,
    authorEmail,
    authoredAt: date.trim(),
    files,
  };
}

async function readCommitFile(
  repoPath: string, sha: string, path: string, signal?: AbortSignal,
) {
  const entry = await runGit(repoPath, [
    '--literal-pathspecs',
    'ls-tree',
    '-z',
    sha,
    '--',
    path,
  ], { signal });
  const [mode, , objectSha] = entry.slice(0, entry.indexOf('\t')).split(' ');
  if (!objectSha) {
    throw new Error('File is not present in the selected commit.');
  }
  if (mode === '160000') {
    return `Subproject commit ${objectSha}\n`;
  }
  if (mode === '040000') {
    throw new Error('Select a file, not a directory.');
  }
  return runGit(repoPath, ['cat-file', 'blob', objectSha], { signal });
}

export async function readCommitFiles(
  repoPath: string, sha: string,
): Promise<GitCommitFilesResponse> {
  const output = await runGit(repoPath, [
    'ls-tree',
    '-r',
    '-z',
    sha,
  ]);
  const files = output.split('\0').filter(Boolean).map((entry) => {
    const separator = entry.indexOf('\t');
    const [mode, , objectSha] = entry.slice(0, separator).split(' ');
    return { path: entry.slice(separator + 1), mode, sha: objectSha };
  });
  return { files };
}

export async function readCommitFileContent(
  repoPath: string, sha: string, path: string,
): Promise<GitCommitFileResponse> {
  const content = await readCommitFile(repoPath, sha, path);
  const binary = content.includes('\0');
  return { content: binary ? '' : content, binary };
}

export async function readCommitDiff(
  repoPath: string, sha: string, path: string, baseSha?: string, signal?: AbortSignal,
): Promise<FileDiffResponse> {
  const detail = await readCommitDetail(repoPath, sha, baseSha, signal);
  const file = detail.files.find((entry) => entry.path === path);
  if (!file) {
    throw new Error('File is not part of this commit.');
  }
  const original = detail.baseSha && file.type !== GitDiffType.added
    ? await readCommitFile(repoPath, detail.baseSha, file.originalPath ?? file.path, signal)
    : '';
  const modified = file.type !== GitDiffType.deleted
    ? await readCommitFile(repoPath, detail.sha, file.path, signal)
    : '';
  if (original.includes('\0') || modified.includes('\0')) {
    throw new Error('Binary files cannot be displayed as text.');
  }
  return { original, modified };
}
