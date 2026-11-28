import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Locate built-in extensions through the app's installed dependencies. */
export const builtinExtensionRegistry: string[] = [
  dirname(fileURLToPath(import.meta.resolve('@glink/extension-github/package.json'))),
  dirname(fileURLToPath(import.meta.resolve('@glink/extension-gitlab/package.json'))),
  dirname(fileURLToPath(import.meta.resolve('@glink/extension-gitea/package.json'))),
];
