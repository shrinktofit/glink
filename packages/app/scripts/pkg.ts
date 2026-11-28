import process from 'node:process';
import { api, utils } from '@electron-forge/core';
import forgeConfig from '../forge.config.ts';
import { stagingDirectory } from './deploy-paths.ts';

async function main(): Promise<void> {
  utils.registerForgeConfigForDirectory(stagingDirectory, forgeConfig);
  const results = await api.package({ dir: stagingDirectory, interactive: false });
  for (const result of results) {
    console.log(`[pkg] Application packaged at ${result.packagedPath}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
