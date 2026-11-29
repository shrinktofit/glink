import { App } from './app.js';

try {
  await App.create();
} catch (error: unknown) {
  document.querySelector('#root')!.textContent
    = error instanceof Error ? error.message : String(error);
}
