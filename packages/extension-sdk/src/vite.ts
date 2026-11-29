import { defineConfig, type UserConfig } from 'vite';

/** Build data-only manifests and backend modules; these extensions have no renderer entry. */
export function extensionViteConfig(): UserConfig {
  return defineConfig({
    build: {
      target: 'node26',
      outDir: 'dist',
      minify: false,
      sourcemap: true,
      lib: {
        entry: { manifest: 'src/manifest.ts', main: 'src/main.ts' },
        formats: ['es'],
        fileName: (_format, name) => `${name}.js`,
      },
      rollupOptions: { external: [/^node:/] },
    },
  });
}
