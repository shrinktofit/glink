import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  protocol,
  screen,
  shell,
  Tray,
} from 'electron';
import { GlinkServer, type GlinkServerOptions } from './server.ts';
import { openDevToolsChannel } from '@glink/protocol/window-controls';
import { appOrigin, appUrl } from './app-protocol.ts';

const storageMigrationKey = 'glink:app-origin-migrated';

export interface AppOptions extends GlinkServerOptions {
  background: boolean;
  iconPath: string;
  preloadPath: string;
}

/** Owns the single service instance, tray and optional browser window. */
export class App {
  static async start(options: AppOptions) {
    const server = await GlinkServer.start(options);
    protocol.handle('app', (request) => {
      if (new URL(request.url).host !== 'glink') {
        return new Response(null, { status: 404 });
      }
      return server.fetch(request);
    });
    const application = new App(server, options.iconPath, options.preloadPath);
    if (!options.background) {
      await application.showWindow();
    }
    console.info(`Glink server listening at ${server.url} (host ${options.host})`);
    return application;
  }

  async showWindow() {
    if (this._quitting) {
      return;
    }
    if (!this._window) {
      const { width, height } = screen.getPrimaryDisplay().workAreaSize;
      const window = new BrowserWindow({
        title: 'Glink',
        width: Math.min(1440, width),
        height: Math.min(960, height),
        minWidth: 900,
        minHeight: 560,
        show: false,
        icon: this._iconPath,
        backgroundColor: '#f5f6f8',
        webPreferences: {
          preload: this._preloadPath,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      this._window = window;
      window.webContents.ipc.handle(openDevToolsChannel, (event) => {
        if (event.senderFrame !== window.webContents.mainFrame
          || event.senderFrame.origin !== appOrigin) {
          throw new Error('Window commands require the Glink main frame.');
        }
        window.webContents.openDevTools();
      });
      window.on('close', (event) => {
        if (!this._quitting) {
          event.preventDefault();
          window.hide();
        }
      });
      window.on('closed', () => {
        this._window = undefined;
        this._windowReady = undefined;
      });
      window.webContents.setWindowOpenHandler(({ url }) => {
        this._openExternalUrl(url);
        return { action: 'deny' };
      });
      window.webContents.on('will-navigate', (event, url) => {
        const target = new URL(url);
        if (target.protocol !== 'app:' || target.host !== 'glink') {
          event.preventDefault();
          this._openExternalUrl(url);
        }
      });
      this._windowReady = this._loadWindow(window);
    }
    try {
      await this._windowReady;
    } catch (error: unknown) {
      this._window?.destroy();
      throw error;
    }
    if (this._window.isMinimized()) {
      this._window.restore();
    }
    this._window.show();
    this._window.focus();
  }

  private constructor(server: GlinkServer, iconPath: string, preloadPath: string) {
    this._server = server;
    this._iconPath = iconPath;
    this._preloadPath = preloadPath;
    const icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
      throw new Error(`Glink tray icon could not be loaded: ${iconPath}`);
    }
    this._tray = new Tray(icon.resize({ width: 20, height: 20 }));
    const show = () => {
      this.showWindow().catch((error: unknown) => {
        this._reportError('无法打开 Glink 窗口', error);
      });
    };
    this._tray.setToolTip(`Glink · ${server.url}`);
    this._tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开窗口', click: show },
      { label: '在浏览器中打开', click: () => this._openExternalUrl(server.url) },
      { type: 'separator' },
      { label: '退出 Glink', click: () => app.quit() },
    ]));
    this._tray.on('click', show);
    app.on('before-quit', (event) => {
      if (!this._stopped) {
        event.preventDefault();
        this._closing ??= this._stop().catch((error: unknown) => {
          this._reportError('Glink 退出失败', error);
          app.exit(1);
        });
      }
    });
  }

  private readonly _server: GlinkServer;
  private readonly _iconPath: string;
  private readonly _preloadPath: string;
  private readonly _tray: Tray;
  private _window?: BrowserWindow;
  private _windowReady?: Promise<void>;
  private _quitting = false;
  private _stopped = false;
  private _closing?: Promise<void>;

  private async _stop() {
    this._quitting = true;
    protocol.unhandle('app');
    await this._server.close();
    this._tray.destroy();
    this._stopped = true;
    app.quit();
  }

  private async _loadWindow(window: BrowserWindow) {
    const bootstrap = `${appOrigin}/__glink_storage`;
    await window.loadURL(bootstrap);
    const migrated = await window.webContents.executeJavaScript(
      `localStorage.getItem(${JSON.stringify(storageMigrationKey)}) === '1'`,
    ) as boolean;
    if (!migrated) {
      await window.loadURL(new URL('/__glink_storage', this._server.url).href);
      const entries = await window.webContents.executeJavaScript(
        'Object.entries(localStorage)',
      ) as Array<[string, string]>;
      await window.loadURL(bootstrap);
      await window.webContents.executeJavaScript(`
        for (const [key, value] of ${JSON.stringify(entries)}) {
          if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
        }
        localStorage.setItem(${JSON.stringify(storageMigrationKey)}, '1');
      `);
    }
    await window.loadURL(appUrl);
  }

  private _openExternalUrl(url: string) {
    const { protocol } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:') {
      shell.openExternal(url).catch((error: unknown) => {
        this._reportError('无法打开浏览器', error);
      });
    }
  }

  private _reportError(title: string, error: unknown) {
    console.error(title, error);
    dialog.showErrorBox(title, error instanceof Error ? error.message : String(error));
  }
}
