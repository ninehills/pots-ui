import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { POTS_IPC_CHANNELS } from '../shared/ipcChannels.js';
import type { ClusterUpdatedEvent } from '../shared/types/pots.js';
import { PotsBackendService, registerPotsIpcHandlers } from './ipcHandlers.js';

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
  });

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
  disposeIpc = () => {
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
