import type { ManifestFunction } from '@glink/extension-sdk';

export default (() => ({
  id: 'glink.gitea',
  name: 'Gitea',
  main: './main.js',
})) satisfies ManifestFunction;
