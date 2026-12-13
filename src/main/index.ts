import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { POTS_IPC_CHANNELS } from '../shared/ipcChannels.js';
import type { ClusterUpdatedEvent, WindowActivitySnapshot } from '../shared/types/pots.js';
import { PotsBackendService, registerPotsIpcHandlers } from './ipcHandlers.js';
import { computeWindowActivity, WindowActivityDeduplicator } from './windowActivity.js';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD_PATH = path.resolve(CURRENT_DIR, '../preload/index.cjs');
const RENDERER_INDEX_PATH = path.resolve(CURRENT_DIR, '../../dist/renderer/index.html');

const PROD_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const DEV_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:18140 ws://127.0.0.1:18140; object-src 'none'; base-uri 'none'; form-action 'none'";

if (process.env.POTS_UI_USER_DATA_DIR && process.env.POTS_UI_USER_DATA_DIR.trim().length > 0) {
  app.setPath('userData', path.resolve(process.env.POTS_UI_USER_DATA_DIR));
}

let disposeIpc: (() => void) | undefined;
let appHidden = false;
let mainWindow: BrowserWindow | undefined;
const windowActivityTracker = new WindowActivityDeduplicator();

function isAppCurrentlyHidden(): boolean {
  if (typeof app.isHidden === 'function') {
    appHidden = app.isHidden();
    return appHidden;
  }
  return appHidden;
}

function readWindowActivityInput(win: BrowserWindow | undefined): {
  readonly isDestroyed: boolean;
  readonly isVisible: boolean;
  readonly isMinimized: boolean;
  readonly isFocused: boolean;
  readonly appHidden: boolean;
} {
  const hidden = isAppCurrentlyHidden();
  if (!win || win.isDestroyed()) {
    return {
      isDestroyed: true,
      isVisible: false,
      isMinimized: false,
      isFocused: false,
      appHidden: hidden,
    };
  }
  return {
    isDestroyed: false,
    isVisible: win.isVisible(),
    isMinimized: win.isMinimized(),
    isFocused: win.isFocused(),
    appHidden: hidden,
  };
}

function getCurrentWindowActivity(): WindowActivitySnapshot {
  const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0];
  return computeWindowActivity(readWindowActivityInput(target));
}

function syncWindowActivity(): void {
  const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0];
  const changed = windowActivityTracker.update(readWindowActivityInput(target));
  if (!changed) {
    return;
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(POTS_IPC_CHANNELS.EVENT_WINDOW_ACTIVITY, changed);
    }
  }
}

function installContentSecurityPolicy(devServerUrl: string | undefined): void {
  const cspValue = devServerUrl ? DEV_CSP : PROD_CSP;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [cspValue],
      },
    });
  });
}

function createMainWindow(devServerUrl: string | undefined): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: '#F4F6F9',
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
    syncWindowActivity();
  });

  const handleWindowVisibleLifecycle = (): void => {
    appHidden = false;
    syncWindowActivity();
  };
  const handleWindowLifecycle = (): void => {
    syncWindowActivity();
  };
  win.on('show', handleWindowVisibleLifecycle);
  win.on('hide', handleWindowLifecycle);
  win.on('minimize', handleWindowLifecycle);
  win.on('restore', handleWindowVisibleLifecycle);
  win.on('focus', handleWindowVisibleLifecycle);
  win.on('blur', handleWindowLifecycle);
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = undefined;
    }
    syncWindowActivity();
  });

  mainWindow = win;

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(RENDERER_INDEX_PATH);
  }

  return win;
}

void app.whenReady().then(() => {
  const devServerUrl = process.env.POTS_UI_DEV_SERVER_URL?.trim() || undefined;
  installContentSecurityPolicy(devServerUrl);

  const userDataDir = process.env.POTS_UI_USER_DATA_DIR?.trim()
    ? path.resolve(process.env.POTS_UI_USER_DATA_DIR)
    : app.getPath('userData');

  const broadcastClusterEvent = (event: ClusterUpdatedEvent): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(POTS_IPC_CHANNELS.EVENT_CLUSTER_UPDATED, event);
      }
    }
  };

  const service = new PotsBackendService({
    userDataDir,
    env: process.env,
    homeDir: os.homedir(),
    onClusterEvent: broadcastClusterEvent,
  });

  const registered = registerPotsIpcHandlers({
    ipcMain,
    service,
    getWindows: () => BrowserWindow.getAllWindows(),
  });

  ipcMain.handle(POTS_IPC_CHANNELS.WINDOW_GET_ACTIVITY, () => getCurrentWindowActivity());

  const handleAppHide = (): void => {
    appHidden = true;
    syncWindowActivity();
  };
  const handleAppShow = (): void => {
    appHidden = false;
    syncWindowActivity();
  };
  const handleAppWindowFocusChange = (): void => {
    if (typeof app.isHidden === 'function') {
      appHidden = app.isHidden();
    }
    syncWindowActivity();
  };
  const appEmitter = app as NodeJS.EventEmitter;
  appEmitter.on('hide', handleAppHide);
  appEmitter.on('show', handleAppShow);
  app.on('did-become-active', handleAppWindowFocusChange);
  app.on('did-resign-active', handleAppWindowFocusChange);
  app.on('browser-window-blur', handleAppWindowFocusChange);
  app.on('browser-window-focus', handleAppWindowFocusChange);

  disposeIpc = () => {
    appEmitter.removeListener('hide', handleAppHide);
    appEmitter.removeListener('show', handleAppShow);
    app.removeListener('did-become-active', handleAppWindowFocusChange);
    app.removeListener('did-resign-active', handleAppWindowFocusChange);
    app.removeListener('browser-window-blur', handleAppWindowFocusChange);
    app.removeListener('browser-window-focus', handleAppWindowFocusChange);
    ipcMain.removeHandler(POTS_IPC_CHANNELS.WINDOW_GET_ACTIVITY);
    windowActivityTracker.reset();
    registered.dispose();
    service.dispose();
  };

  createMainWindow(devServerUrl);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow(devServerUrl);
    }
  });
});

app.on('before-quit', () => {
  disposeIpc?.();
  disposeIpc = undefined;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || process.env.POTS_UI_TEST_MODE === '1') {
    app.quit();
  }
});
