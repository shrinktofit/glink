import { fileURLToPath } from 'node:url';
import { defineConfig, globalIgnores, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import stf from '@shrinktofit/eslint-config';
import node from '@shrinktofit/eslint-config/node';
import vue from '@shrinktofit/eslint-config/vue';

export default defineConfig([
  globalIgnores(['vendor/vscode/']),
  includeIgnoreFile([
    fileURLToPath(new URL('.gitignore', import.meta.url)),
    fileURLToPath(new URL('packages/app/.gitignore', import.meta.url)),
    fileURLToPath(new URL('packages/merge-editor/.gitignore', import.meta.url)),
  ], { gitignoreResolution: true }),
  {
    settings: {
      node: {
        version: '>=26.0.0',
      },
    },
  },
  ...stf.configs.recommended,
  ...stf.configs.conventions,
  ...vue.configs.recommended,
  {
    files: ['packages/web-app/src/**/*.{ts,vue}'],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ['packages/merge-editor/src/**/*.ts'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: [
      'eslint.config.ts',
      'packages/*/*.config.ts',
      'packages/app/**/*.ts',
      'packages/mcp/**/*.ts',
      'packages/extension-*/**/*.ts',
      'packages/contribution-point-service/**/*.ts',
      'packages/utils/**/*.ts',
      'packages/shell/**/*.ts',
      'packages/merge-editor/scripts/**/*.ts',
    ],
    extends: [node.configs.recommended],
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        extraFileExtensions: ['.vue'],
      },
    },
  },
]);
