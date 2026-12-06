# @glink/shell

Desktop integration for Node.js and Electron main processes. The public API hides
the differences between Windows, macOS, and Linux.

```ts
import { findVisualStudioCode, openInVisualStudioCode } from '@glink/shell/editors';

await findVisualStudioCode(); // Application path, or undefined when not installed.
await openInVisualStudioCode(['/absolute/worktree', '/absolute/another-worktree']);
```

Opening uses a new window. Multiple directories form one multi-root workspace;
selected parent and child directories remain separate roots. All paths must be
absolute. `applicationPath` can override discovery: an executable on Windows or
Linux, and an application bundle or executable on macOS.

Discovery uses Windows installation registry entries, macOS Bundle IDs, and Linux
PATH / standard package locations. Successful automatic discovery is cached until
the path disappears; a failed discovery is retried on the next request.

The editor runs on the machine hosting Glink. It lives independently of Glink.

```ts
import { getFileManagerName, openInFileManager } from '@glink/shell/file-manager';

getFileManagerName(); // File Explorer, Finder, or File Manager (the Linux desktop default).
await openInFileManager('/absolute/worktree');
```

The file-manager operation opens the directory itself, rather than selecting it in
its parent. Like editor opening, it runs on the Glink host and requires an absolute path.

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the GitHub Desktop attribution.
