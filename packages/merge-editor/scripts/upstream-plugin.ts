import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import type { Plugin } from 'vite';
import { mergeTranslations } from './merge-translations.ts';

export function upstreamMergeEditorPlugin(packageRoot: string): Plugin {
  const upstream = join(packageRoot, '.generated/vscode/src/vs');
  const monaco = realpathSync(join(packageRoot, 'node_modules/monaco-editor/esm/vs'));
  const fullImplementations = new Set([
    'base/common/arrays.js',
    'base/common/collections.js',
    'base/common/lifecycle.js',
    'editor/common/core/ranges/lineRange.js',
    'editor/common/core/text/textLength.js',
  ]);
  return {
    name: 'vscode-merge-editor',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'glink:merge-engine') {
        return join(upstream, 'workbench/contrib/mergeEditor/browser/standalone.ts')
          .replaceAll('\\', '/');
      }
      if (!importer || !source.startsWith('.')) {
        return;
      }
      const path = resolve(dirname(importer.split('?')[0]), source);
      if (!path.startsWith(upstream)) {
        return;
      }
      const name = relative(upstream, path).replaceAll('\\', '/').replace(/\.ts$/u, '.js');
      const shared = join(monaco, name);
      if (!name.startsWith('workbench/') && !name.startsWith('base/common/observable')
        && !fullImplementations.has(name) && existsSync(shared)) {
        return `\0monaco-bridge:${name}`;
      }
      const original = path.replace(/\.js$/u, '.ts');
      if (existsSync(original)) {
        return original.replaceAll('\\', '/');
      }
      if (existsSync(path)) {
        return path.replaceAll('\\', '/');
      }
      throw new Error(`Missing VS Code dependency: ${name}`);
    },
    load(id) {
      if (!id.startsWith('\0monaco-bridge:')) {
        return;
      }
      const name = id.slice('\0monaco-bridge:'.length);
      if (name === 'nls.js') {
        return `export * from 'monaco-editor/nls.js';
          import { localize as originalLocalize } from 'monaco-editor/nls.js';
          const translations = ${JSON.stringify(mergeTranslations)};
          export function localize(key, message, ...args) {
            const id = typeof key === 'object' ? key.key : key;
            return originalLocalize(key,
              document.documentElement.lang.startsWith('zh')
                ? translations[id] ?? message : message, ...args);
          }`;
      }
      let code = `export * from 'monaco-editor/${name}';\n`;
      const original = join(upstream, name).replace(/\.js$/u, '.ts');
      if (!existsSync(original)) {
        return code;
      }
      const source = ts.createSourceFile(
        original, readFileSync(original, 'utf8'), ts.ScriptTarget.Latest, true,
      );
      const compiled = readFileSync(join(monaco, name), 'utf8');
      for (const statement of source.statements) {
        if (ts.isEnumDeclaration(statement)
          && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ConstKeyword)
          && statement.modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
          && !new RegExp(`(?:var|const|let|class|function) ${statement.name.text}\\b`, 'u')
            .test(compiled)) {
          code += ts.transpileModule(statement.getText(source), {
            compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
          }).outputText;
        }
      }
      return code;
    },
  };
}
