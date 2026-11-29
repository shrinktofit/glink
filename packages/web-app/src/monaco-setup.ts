import 'monaco-editor/features/codicon/register';
import 'monaco-editor/features/contextmenu/register';
import { editor } from 'monaco-editor/editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

// Web fonts can arrive after editor creation; refresh Monaco's cached glyph measurements.
document.fonts.addEventListener('loadingdone', () => {
  editor.remeasureFonts();
});
