import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, net, protocol, session, shell } from 'electron';
import { openStore, type Store } from '@mana-lab/database';
import { Channels, type AppEvent } from '../shared/api.js';
import { AppSettingsSchema, defaultSettings, type AppSettings } from '../shared/settings.js';
import { CatalogService } from './catalog-service.js';
import { DeckService } from './deck-service.js';
import { ImageCache } from './image-cache.js';
import { EnginePool } from './engine-pool.js';
import { ExperimentScheduler } from './experiment-scheduler.js';
import { GameService } from './game-service.js';
import { OptimizerService } from './optimizer-service.js';
import { restoreDatabase } from './backup.js';
import { beginSession, endSession, logCrash } from './session-marker.js';
import { registerIpc } from './ipc.js';
import { resolveJava } from './java.js';
import { installMenu } from './menu.js';
import { resolveAppPaths } from './paths.js';

// Tests and portable setups can isolate all user data.
if (process.env.MANA_LAB_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.MANA_LAB_USER_DATA));
}
app.setName('Mana Lab');

// Card images are served from the local cache through a dedicated scheme (see ImageCache).
protocol.registerSchemesAsPrivileged([{ scheme: 'manalab-img', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow: BrowserWindow | null = null;
let store: Store | null = null;
let pool: EnginePool | null = null;
let scheduler: ExperimentScheduler | null = null;
let games: GameService | null = null;
let optimizer: OptimizerService | null = null;
let appPaths: ReturnType<typeof resolveAppPaths> | null = null;

/** Interrupts runs (resumable) and stops every engine process: no orphaned JVMs. */
async function stopEverything(): Promise<void> {
  await optimizer?.shutdown();
  await scheduler?.shutdown();
  await games?.shutdown();
  await pool?.shutdown();
}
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
  // A crashed renderer is logged and reloaded; the main process, database and engines keep running.
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    if (appPaths) logCrash(appPaths.logDir, 'renderer', `${details.reason} (exit code ${details.exitCode})`);
    if (details.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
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
  appPaths = paths;
  // Crash recovery: note whether the last session quit cleanly, and log failures locally.
  const previous = beginSession(paths.dataDir);
  process.on('uncaughtException', (e) => logCrash(paths.logDir, 'main', e));
  process.on('unhandledRejection', (e) => logCrash(paths.logDir, 'main (unhandled rejection)', e));
  store = openStore(paths.databaseFile);
  const interrupted = store.experiments.markInterrupted();
  if (interrupted.length > 0) console.log(`[mana-lab] ${interrupted.length} experiment(s) were interrupted and can be resumed`);
  const interruptedGames = store.games.interruptStale();
  const interruptedOptimizations = store.optimizations.markInterrupted();
  const startup = {
    uncleanShutdown: previous.unclean,
    previousStartedAt: previous.startedAt,
    interrupted: {
      // Experiments that belong to an optimization are resumed through it.
      experiments: interrupted.filter((id) => !store?.experiments.get(id)?.optimizationId).length,
      optimizations: interruptedOptimizations.length,
      games: interruptedGames,
    },
  };

  const s = store;
  const loadSettings = (): AppSettings => {
    const parsed = AppSettingsSchema.safeParse({ ...defaultSettings(os.cpus().length), ...(s.settings.get<Partial<AppSettings>>('app') ?? {}) });
    return parsed.success ? parsed.data : defaultSettings(os.cpus().length);
  };
  let settings = loadSettings();

  pool = new EnginePool({
    paths: paths.engine,
    javaPath: () => resolveJava(settings.javaPath, undefined, paths.bundledJava),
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
  games = new GameService({ store, startEngine: () => p.startGameEngine(), stopEngine: (c) => p.stopGameEngine(c) });
  games.on('event', (event) => broadcast(event));
  optimizer = new OptimizerService({
    store,
    scheduler,
    validate: (id) => decks.validate(id),
    settings: () => ({ batchSize: settings.batchSize, deckRules: settings.deckRules }),
  });
  optimizer.on('progress', (progress) => broadcast({ type: 'optimization.progress', progress }));
  optimizer.on('finished', (f) => broadcast({ type: 'optimization.finished', ...f }));
  const catalog = new CatalogService(store, () => p.startCatalogEngine(), paths.engine.forgePin.commit);
  catalog.on('status', (status) => broadcast({ type: 'catalog.status', status }));
  const images = new ImageCache({
    dir: path.join(paths.dataDir, 'cache', 'card-images'),
    fetch: (url, init) => net.fetch(url, init),
    enabled: () => settings.downloadImages && !process.env.MANA_LAB_NO_IMAGE_DOWNLOADS,
    maxBytes: () => settings.imageCacheMb * 1024 * 1024,
  });
  protocol.handle('manalab-img', async (request) => {
    // manalab-img://card/<name>?set=<Forge set code>&cn=<collector number>
    const url = new URL(request.url);
    const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
    const set = url.searchParams.get('set')?.toUpperCase() || null;
    const scryfallSet = set ? (s.db.get<{ c: string | null }>('SELECT scryfall_code AS c FROM card_sets WHERE code = $set', { set })?.c ?? set.toLowerCase()) : null;
    const file = name ? await images.get({ name, scryfallSet, collectorNumber: url.searchParams.get('cn') || null }) : null;
    if (!file) return new Response('image unavailable', { status: 404 });
    return new Response(images.read(file), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=604800' } });
  });

  registerIpc({
    store,
    paths,
    pool,
    decks,
    scheduler,
    catalog,
    images,
    games,
    optimizer,
    startup,
    restoreAndRestart: async (backupFile) => {
      shuttingDown = true;
      await stopEverything();
      store?.db.close();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      restoreDatabase(paths.databaseFile, backupFile, path.join(path.dirname(paths.databaseFile), `before-restore-${stamp}.sqlite`));
      endSession(paths.dataDir);
      // Tests set MANA_LAB_NO_RELAUNCH so the restarted app does not escape the test runner.
      if (!process.env.MANA_LAB_NO_RELAUNCH) app.relaunch();
      app.exit(0);
    },
    collectionChanged: () => broadcast({ type: 'collection.changed' }),
    broadcast,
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
  // Warm the utility engine, then build the card catalog if this engine has not exported it yet.
  void pool
    .utilityClient()
    .catch(() => undefined)
    .then(() => catalog.ensure())
    .then(() => decks.enrichMetadata())
    .catch(() => undefined);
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
      await stopEverything();
    } finally {
      store?.db.close();
      if (appPaths) endSession(appPaths.dataDir);
      app.exit(0);
    }
  })();
});
