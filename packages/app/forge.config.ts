import { fileURLToPath } from 'node:url';
import type { ForgeConfig } from '@electron-forge/shared-types';

const config: ForgeConfig = {
  outDir: fileURLToPath(new URL('./.pkg', import.meta.url)),
  packagerConfig: {
    name: 'Glink',
    executableName: 'Glink',
    appBundleId: 'dev.glink.app',
    icon: fileURLToPath(new URL('./assets/icon.ico', import.meta.url)),
    asar: { unpack: '**/app-path/main' },
    // pnpm deploy already selected and materialized the production dependencies.
    prune: false,
  },
};

export default config;
