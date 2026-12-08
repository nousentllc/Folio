// Folio main process bootstrap: privileged app:// scheme serving the built
// renderer, single BrowserWindow, menu, IPC registration, smoke harness.
import { app, BrowserWindow, ipcMain, protocol, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { registerIpc } from './ipc';
import { buildMenu } from './menu';
import { initLogger, log } from './logger';
import { initStores } from './stores';
import { setBackupDir, setRecoveryDir } from './sessions';
import { initSmokeEvents, runSmoke } from './smoke';
import { JobManager } from './jobs/manager';

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.map': 'application/json',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
  },
]);

// Smoke tests use a disposable profile so verification never alters a real
// user's recents, settings, recovery entries, or durable job history.
if (process.env.FOLIO_SMOKE_USER_DATA) {
  app.setPath('userData', process.env.FOLIO_SMOKE_USER_DATA);
}

let mainWindow: BrowserWindow | null = null;

function registerAppProtocol(): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const file = path.normalize(path.join(RENDERER_DIR, pathname));
    if (!file.startsWith(RENDERER_DIR)) {
      return new Response('forbidden', { status: 403 });
    }
    try {
      const data = await fs.promises.readFile(file);
      const mime = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      return new Response(new Uint8Array(data), { headers: { 'content-type': mime } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  void net; // net.fetch not used; manual read keeps mime control
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#171a1f',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // TECH_DEBT: enable sandbox after trimming preload to pure IPC
      spellcheck: false,
    },
  });
  let rendererReady = false;
  let closeApproved = false;
  let closePending = false;
  const resolveClose = (event: Electron.IpcMainEvent, allow: boolean) => {
    if (event.sender !== win.webContents) return;
    log('info', 'app.closeResolved', { allow });
    closePending = false;
    if (!allow) return;
    closeApproved = true;
    win.close();
  };
  ipcMain.on('app:closeResolved', resolveClose);
  win.webContents.once('did-finish-load', () => {
    rendererReady = true;
  });
  win.on('close', (event) => {
    if (closeApproved || !rendererReady || win.webContents.isDestroyed()) return;
    event.preventDefault();
    if (closePending) return;
    closePending = true;
    log('info', 'app.closeRequested');
    win.webContents.send('app:requestClose');
  });
  win.once('ready-to-show', () => win.show());
  void win.loadURL('app://bundle/index.html');
  win.on('closed', () => {
    ipcMain.removeListener('app:closeResolved', resolveClose);
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // macOS: PDFs opened from Finder
  const pendingOpen: string[] = [];
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (mainWindow) {
      mainWindow.webContents.send('command', { id: 'open-path', arg: filePath });
    } else {
      pendingOpen.push(filePath);
    }
  });

  void app.whenReady().then(async () => {
    const userData = app.getPath('userData');
    initLogger(userData);
    initStores(userData);
    setBackupDir(path.join(userData, 'backups'));
    await setRecoveryDir(path.join(userData, 'recovery'));
    const jobs = new JobManager(path.join(userData, 'jobs'), path.join(app.getPath('temp'), 'Folio', 'jobs'));
    await jobs.init();
    registerAppProtocol();
    initSmokeEvents();
    registerIpc(() => mainWindow, buildMenu, jobs);
    buildMenu();
    mainWindow = createWindow();
    log('info', 'app.ready', { version: app.getVersion(), userData });

    mainWindow.webContents.once('did-finish-load', () => {
      for (const p of pendingOpen.splice(0)) {
        mainWindow?.webContents.send('command', { id: 'open-path', arg: p });
      }
    });

    const smokeOut = process.env.FOLIO_SMOKE_OUT;
    const smokeFile = process.env.FOLIO_SMOKE_FILE;
    if (smokeOut && smokeFile) {
      void runSmoke(mainWindow, smokeFile, smokeOut);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
