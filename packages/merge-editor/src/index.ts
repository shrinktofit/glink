import { createUpstreamMergeEditor } from 'glink:merge-engine';
import './style.css';

export interface MergeEditorInput {
  content: string;
  title: string;
  description?: string;
  detail?: string;
}

export interface MergeEditorOptions {
  base: string;
  incoming: MergeEditorInput;
  current: MergeEditorInput;
  result: string;
  resetResult: boolean;
  path: string;
  language: string;
  fontFamily: string;
  fontSize?: number;
}

export interface MergeEditorSession {
  readonly ready: Promise<void>;
  readonly value: string;
  readonly dirty: boolean;
  readonly remainingConflicts: number;
  valueWithConflictMarkers(): Promise<string>;
  onChange(listener: () => void, signal: AbortSignal): void;
  focus(): void;
  nextConflict(): void;
  markSaved(): void;
  setReadOnly(value: boolean): void;
  dispose(): void;
}

export function createMergeEditor(
  container: HTMLElement, options: MergeEditorOptions,
): MergeEditorSession {
  return createUpstreamMergeEditor(container, options);
}
