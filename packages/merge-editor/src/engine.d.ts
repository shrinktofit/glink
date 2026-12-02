declare module 'glink:merge-engine' {
  export function createUpstreamMergeEditor(
    container: HTMLElement,
    options: import('./index.ts').MergeEditorOptions,
  ): import('./index.ts').MergeEditorSession;
}

declare module '*.css';
