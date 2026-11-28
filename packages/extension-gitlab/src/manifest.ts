import type { ManifestFunction } from '@glink/extension-sdk';

export default (() => ({
  id: 'glink.gitlab',
  name: 'GitLab',
  main: './main.js',
})) satisfies ManifestFunction;
