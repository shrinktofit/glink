import type { ManifestFunction } from '@glink/extension-sdk';

export default (() => ({
  id: 'glink.github',
  name: 'GitHub',
  main: './main.js',
})) satisfies ManifestFunction;
