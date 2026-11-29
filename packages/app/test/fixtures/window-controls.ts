import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Menu } from 'electron';
import { App } from '../../src/app.ts';
import { appUrl, registerAppScheme } from '../../src/app-protocol.ts';

registerAppScheme();

const [directory, preloadPath] = process.argv.slice(2);
assert(isAbsolute(directory) && directory.startsWith(join(tmpdir(), 'glink-window-controls-')));
app.setPath('userData', join(directory, 'profile'));
let phase = 'starting Electron';

async function testWindowControls() {
  // Keep all test-owned windows hidden without changing production window behavior.
  app.on('browser-window-created', (_event, window) => {
    window.on('show', () => window.hide());
  });
  await app.whenReady();
  phase = 'seeding legacy storage';
  Menu.setApplicationMenu(null);
  const legacy = createServer((_request, response) => response.end('<title>Legacy Glink</title>'));
  const listening = once(legacy, 'listening');
  legacy.listen(0, '127.0.0.1');
  await listening;
  const address = legacy.address();
  assert(address && typeof address !== 'string');
  const httpUrl = `http://127.0.0.1:${address.port}`;
  const legacyWindow = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  await legacyWindow.loadURL(httpUrl);
  await legacyWindow.webContents.executeJavaScript(
    'localStorage.setItem(\'glink-fixture-preferences\', \'preserved\')',
  );
  await new Promise<void>((fulfill, reject) => legacy.close((error) =>
    error ? reject(error) : fulfill()));
  const webRoot = fileURLToPath(new URL('../../../web-app/dist', import.meta.url));
  phase = 'starting services';
  const application = await App.start({
    glinkHome: join(directory, 'home'),
    glinkVersion: app.getVersion(),
    webRoot,
    cacheFrontendFiles: false,
    host: '127.0.0.1',
    port: address.port,
    background: true,
    iconPath: fileURLToPath(new URL('../../assets/icon.png', import.meta.url)),
    preloadPath,
  });
  phase = 'loading native window';
  await application.showWindow();
  legacyWindow.destroy();
  const window = BrowserWindow.getAllWindows()[0];
  const contents = window.webContents;
  assert.equal(contents.getURL(), appUrl);
  assert.equal(await contents.executeJavaScript(
    'localStorage.getItem(\'glink-fixture-preferences\')',
  ), 'preserved');
  phase = 'fetching health';
  assert.deepEqual(await contents.executeJavaScript(
    'fetch(\'/api/health\').then(response => response.json())',
  ), { service: 'glink' });
  phase = 'mounting frontend';
  await contents.executeJavaScript(`new Promise((fulfill, reject) => {
    if (document.querySelector('#root .v-application')) { fulfill(); return; }
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error('Glink frontend did not mount: ' + document.body.textContent));
    }, 10000);
    const observer = new MutationObserver(() => {
      if (document.querySelector('#root .v-application')) {
        clearTimeout(timer);
        observer.disconnect();
        fulfill();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  })`);
  phase = 'creating shared workspace';
  await contents.executeJavaScript(`fetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Protocol fixture', worktreePaths: [] })
  }).then(response => {
    if (!response.ok) throw new Error('Could not create fixture workspace');
    return response.json();
  })`);
  const catalog = await fetch(`${httpUrl}/api/glink/state`).then((response) => response.json()) as {
    workspaces: Array<{ name: string }>;
  };
  assert(catalog.workspaces.some((workspace) => workspace.name === 'Protocol fixture'));
  phase = 'reading progress';
  const stream = await contents.executeJavaScript(`fetch('/api/worktree-deletion/preflight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ worktreePath: ${JSON.stringify(join(directory, 'missing'))} })
  }).then(async response => {
    const reader = response.body.getReader();
    const first = await reader.read();
    const decoder = new TextDecoder();
    let text = decoder.decode(first.value);
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { type: response.headers.get('content-type'), text };
  })`) as { type: string; text: string };
  assert(stream.type.includes('application/x-ndjson'));
  assert(stream.text.split('\n').some((line) => line && 'progress' in JSON.parse(line)));
  assert.deepEqual(await contents.executeJavaScript(`({
    node: typeof require,
    process: typeof process,
    devTools: typeof window.glinkWindow?.openDevTools
  })`), { node: 'undefined', process: 'undefined', devTools: 'function' });

  phase = 'opening developer tools';
  let opened = once(contents, 'devtools-opened');
  await contents.executeJavaScript('window.glinkWindow.openDevTools()');
  await opened;
  assert(contents.isDevToolsOpened());
  phase = 'closing developer tools';
  let closed = once(contents, 'devtools-closed');
  contents.closeDevTools();
  await closed;

  phase = 'reloading';
  await contents.executeJavaScript('window.readingMarker = true');
  const loaded = once(contents, 'did-finish-load');
  await contents.executeJavaScript('setTimeout(() => window.location.reload(), 0)');
  await loaded;
  assert.equal(await contents.executeJavaScript('typeof window.readingMarker'), 'undefined');
  phase = 'reopening developer tools';
  opened = once(contents, 'devtools-opened');
  await contents.executeJavaScript('window.glinkWindow.openDevTools()');
  await opened;
  phase = 'closing reloaded developer tools';
  closed = once(contents, 'devtools-closed');
  contents.closeDevTools();
  await closed;

  phase = 'checking untrusted frame';
  await contents.loadURL('data:text/html,<html><title>Unrelated document</title></html>');
  await assert.rejects(contents.executeJavaScript('window.glinkWindow.openDevTools()'),
    /Window commands require the Glink main frame/);
  assert(!contents.isDevToolsOpened());
  console.log('GLINK_WINDOW_TEST ' + JSON.stringify({
    customProtocol: true,
    frontend: true,
    sharedHttpState: true,
    migratedStorage: true,
    streamedProgress: true,
    nativeWindow: true,
    reloaded: true,
    isolated: true,
    rejectedUntrusted: true,
  }));
  app.quit();
}

const watchdog = setTimeout(() => {
  console.error(`Native window test timed out while ${phase}.`);
  app.exit(1);
}, 40000);

testWindowControls().finally(() => clearTimeout(watchdog)).catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
