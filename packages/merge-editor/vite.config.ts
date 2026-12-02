import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { upstreamMergeEditorPlugin } from './scripts/upstream-plugin.ts';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  plugins: [upstreamMergeEditorPlugin(root)],
  build: {
    emptyOutDir: false,
    outDir: 'lib',
    sourcemap: true,
    lib: {
      entry: 'src/index.ts',
      formats: ['es'],
      fileName: 'index',
      cssFileName: 'style',
    },
    rolldownOptions: {
      external: (id) => id.startsWith('monaco-editor/'),
    },
  },
});
