import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, session, shell } from 'electron';
import { openStore, type Store } from '@mana-lab/database';
import { Channels, type AppEvent } from '../shared/api.js';
import { AppSettingsSchema, defaultSettings, type AppSettings } from '../shared/settings.js';
import { DeckService } from './deck-service.js';
import { EnginePool } from './engine-pool.js';
import { ExperimentScheduler } from './experiment-scheduler.js';
import { registerIpc } from './ipc.js';
import { resolveJava } from './java.js';
import { installMenu } from './menu.js';
import { resolveAppPaths } from './paths.js';

// Tests and portable setups can isolate all user data.
if (process.env.MANA_LAB_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.MANA_LAB_USER_DATA));
}
app.setName('Mana Lab');

let mainWindow: BrowserWindow | null = null;
let store: Store | null = null;
let pool: EnginePool | null = null;
let scheduler: ExperimentScheduler | null = null;
let shuttingDown = false;

function broadcast(event: AppEvent): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(Channels.event, event);
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Mana Lab',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  // No new windows and no navigation away from the app; external links open in the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow?.webContents.getURL()) e.preventDefault();
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
  }
}

async function start(): Promise<void> {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  const paths = resolveAppPaths();
  store = openStore(paths.databaseFile);
  const interrupted = store.experiments.markInterrupted();
  if (interrupted.length > 0) console.log(`[mana-lab] ${interrupted.length} experiment(s) were interrupted and can be resumed`);

  const s = store;
  const loadSettings = (): AppSettings => {
    const parsed = AppSettingsSchema.safeParse({ ...defaultSettings(os.cpus().length), ...(s.settings.get<Partial<AppSettings>>('app') ?? {}) });
    return parsed.success ? parsed.data : defaultSettings(os.cpus().length);
  };
  let settings = loadSettings();

  pool = new EnginePool({
    paths: paths.engine,
    javaPath: () => resolveJava(settings.javaPath),
    forgeHomeRoot: paths.forgeHomeRoot,
    logDir: paths.logDir,
    onStatus: (status) => broadcast({ type: 'engine.status', status }),
  });
  scheduler = new ExperimentScheduler(store, pool, {
    batchSize: () => settings.batchSize,
    heapMbPerWorker: () => settings.heapMbPerWorker,
  });
  scheduler.on('progress', (progress) => broadcast({ type: 'experiment.progress', progress }));
  scheduler.on('finished', (f) => broadcast({ type: 'experiment.finished', ...f }));
  const p = pool;
  const decks = new DeckService(store, () => p.utilityClient(), () => broadcast({ type: 'decks.changed' }));

  registerIpc({
    store,
    paths,
    pool,
    decks,
    scheduler,
    settings: () => settings,
    saveSettings: (next) => {
      settings = next;
      s.settings.set('app', next);
    },
  });

  installMenu(() => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    broadcast({ type: 'navigate', route: 'settings' });
  });
  createWindow();
  // Warm the utility engine in the background; the UI shows its status.
  void pool.utilityClient().catch(() => undefined);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(start, (e) => {
    console.error(e);
    app.quit();
  });
}

// macOS convention: closing the window keeps the app (and any running experiment) alive;
// clicking the Dock icon reopens it. Elsewhere, closing the window quits.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (store && BrowserWindow.getAllWindows().length === 0) createWindow();
});

// Stop experiments (resumable) and every engine process before exiting: no orphaned JVMs.
app.on('before-quit', (e) => {
  if (shuttingDown) return;
  shuttingDown = true;
  e.preventDefault();
  void (async () => {
    try {
      await scheduler?.shutdown();
      await pool?.shutdown();
    } finally {
      store?.db.close();
      app.exit(0);
    }
  })();
});
