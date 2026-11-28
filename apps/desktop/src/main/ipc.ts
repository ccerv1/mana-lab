import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Store } from '@mana-lab/database';
import { Channels, Inputs, type AppEvent, type AppInfo, type DeckDetail, type ExportResult, type ReplayData, type StartupStatus } from '../shared/api.js';
import { backupDatabase, inspectBackup } from './backup.js';
import { AppSettingsSchema, defaultSettings, type AppSettings } from '../shared/settings.js';
import { collectionCsv, parseCollection } from '@mana-lab/card-data';
import type { CatalogService } from './catalog-service.js';
import type { DeckService } from './deck-service.js';
import { experimentPairs } from './experiment-pairs.js';
import { resolveJava } from './java.js';
import type { GameService } from './game-service.js';
import type { ImageCache } from './image-cache.js';
import type { EnginePool } from './engine-pool.js';
import type { ExperimentScheduler } from './experiment-scheduler.js';
import { OptimizationConfigSchema } from '@mana-lab/domain';
import { optimizationDetail, optimizationList } from './optimizer-report.js';
import type { OptimizerService } from './optimizer-service.js';
import { bundledDeckFiles, type AppPaths } from './paths.js';
import { experimentDetail, experimentJson, resultsCsv, safeFileName } from './reports.js';
import { createTemplateExperiment } from './templates.js';
import { collectNotices, noticesText } from './notices.js';

export interface IpcDeps {
  store: Store;
  paths: AppPaths;
  pool: EnginePool;
  decks: DeckService;
  scheduler: ExperimentScheduler;
  catalog: CatalogService;
  images: ImageCache;
  games: GameService;
  optimizer: OptimizerService;
  settings: () => AppSettings;
  saveSettings: (s: AppSettings) => void;
  /** Tells windows that collection data changed (counts, conflicts). */
  collectionChanged: () => void;
  broadcast: (event: AppEvent) => void;
  startup: StartupStatus;
  /** Stops every engine, closes the database, swaps in the backup and restarts the app. */
  restoreAndRestart: (backupFile: string) => Promise<void>;
}

const MAX_IMPORT_BYTES = 1_000_000;

/** Only the app's own window may call the API. */
function assertTrusted(e: IpcMainInvokeEvent): void {
  const url = e.senderFrame?.url ?? '';
  if (!(url.startsWith('file://') || url.startsWith(process.env.ELECTRON_RENDERER_URL ?? '\u0000'))) {
    throw new Error('Untrusted IPC sender');
  }
}

function handle<T>(channel: string, fn: (input: unknown, e: IpcMainInvokeEvent) => T | Promise<T>): void {
  ipcMain.handle(channel, async (e, input: unknown) => {
    assertTrusted(e);
    return fn(input, e);
  });
}

function parse<C extends keyof typeof Inputs>(channel: C, input: unknown) {
  return Inputs[channel].parse(input) as ReturnType<(typeof Inputs)[C]['parse']>;
}

function playedReplay(store: Store, id: string): ReplayData | null {
  const g = store.games.get(id);
  const log = g ? store.games.log(id) : null;
  if (!g || !log) return null;
  return {
    kind: 'played',
    id,
    title: g.players.map((p) => p.deckName).join(' vs '),
    perspective: g.mode === 'ai_vs_ai' ? 'both_hands' : 'player',
    engineCommit: g.engineCommit,
    seats: g.players.map((p) => ({
      seat: p.seat,
      playerId: p.forgePlayerId ?? `seat${p.seat}`,
      name: p.name,
      deckName: p.deckName,
      versionNumber: p.versionNumber,
      deckId: p.deckId,
      controller: p.controller,
    })),
    // The loser's own reason (e.g. life reached 0), not the game-level "all opponents lost".
    outcome: { outcome: g.outcome ?? g.status, winnerSeat: g.winnerSeat, reason: g.players.find((p) => p.lossReason)?.lossReason ?? null, turns: g.totalTurns },
    log,
  };
}

function simulationReplay(store: Store, resultId: string): ReplayData | null {
  const r = store.experiments.resultById(resultId);
  const log = r ? store.experiments.simulationLog(resultId) : null;
  if (!r || !log) return null;
  const ids = log.snapshots[0]?.state.players.map((p) => p.id) ?? ['p0', 'p1'];
  const seats = r.deckVersionIds.map((versionId, seat) => {
    const v = store.decks.getVersion(versionId);
    const deck = v ? store.decks.getDeck(v.deckId) : null;
    return {
      seat,
      playerId: ids[seat] ?? `p${seat}`,
      name: deck ? `${deck.name} (AI)` : `Deck ${seat === 0 ? 'A' : 'B'}`,
      deckName: deck?.name ?? '?',
      versionNumber: v?.versionNumber ?? 0,
      deckId: v?.deckId ?? '',
      controller: 'ai' as const,
    };
  });
  return {
    kind: 'simulation',
    id: resultId,
    title: `${seats.map((s) => s.deckName).join(' vs ')} · game ${r.result.gameIndex + 1}`,
    perspective: 'both_hands',
    engineCommit: r.engineCommit,
    seats,
    outcome: { outcome: r.result.outcome, winnerSeat: r.result.winnerSeat, reason: r.result.players.find((p) => p.lossReason)?.lossReason ?? null, turns: r.result.turns },
    log,
  };
}

async function saveText(e: IpcMainInvokeEvent, defaultName: string, filters: Electron.FileFilter[], content: () => string): Promise<ExportResult> {
  const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  const options = { defaultPath: path.join(app.getPath('documents'), defaultName), filters };
  const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (r.canceled || !r.filePath) return { saved: false, path: null };
  writeFileSync(r.filePath, content(), 'utf8');
  return { saved: true, path: r.filePath };
}

export function registerIpc(d: IpcDeps): void {
  handle(Channels.appInfo, (): AppInfo => ({
    appVersion: app.getVersion(),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    platform: `${process.platform}-${process.arch}`,
    cpuCount: os.cpus().length,
    dataDir: d.paths.dataDir,
    databasePath: d.paths.databaseFile,
    engine: {
      bridgeJar: d.paths.engine.bridgeJar,
      forgeAssetsDir: d.paths.engine.forgeAssetsDir,
      missing: d.pool.missing(),
      forgeTag: d.paths.engine.forgePin.tag,
      forgeCommit: d.paths.engine.forgePin.commit,
    },
    java: (() => {
      const java = resolveJava(d.settings().javaPath, undefined, d.paths.bundledJava);
      return { path: java, bundled: java === d.paths.bundledJava };
    })(),
    bundledDecks: bundledDeckFiles(d.paths.decksDir).map((f) => path.basename(f)),
    startup: d.startup,
  }));

  handle(Channels.engineStatus, () => d.pool.status);
  handle(Channels.engineStart, async () => {
    await d.pool.utilityClient().catch(() => undefined);
    return d.pool.status;
  });

  // ------------------------------------------------------------ decks
  handle(Channels.decksList, () => d.store.decks.list());
  handle(Channels.decksGet, (input): DeckDetail => {
    const { deckId } = parse('decks:get', input);
    const deck = d.store.decks.getDeck(deckId);
    if (!deck) throw new Error('Deck not found');
    const versions = d.store.decks.versions(deckId);
    return {
      deck,
      versions,
      usedByExperiments: Object.fromEntries(versions.map((v) => [v.id, d.store.experiments.experimentsUsingVersion(v.id).length])),
    };
  });
  handle(Channels.decksVersion, (input) => d.decks.versionDetail(parse('decks:version', input).versionId));
  handle(Channels.decksImportFiles, async (_input, e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: 'Import decks',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Deck lists', extensions: ['dck', 'txt', 'dec'] },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (r.canceled || r.filePaths.length === 0) return { imported: [], errors: [], cancelled: true };
    const items: Array<{ text: string; fileName: string }> = [];
    const errors: Array<{ source: string; message: string }> = [];
    for (const file of r.filePaths) {
      if (statSync(file).size > MAX_IMPORT_BYTES) {
        errors.push({ source: path.basename(file), message: 'file is too large to be a deck list' });
        continue;
      }
      items.push({ text: readFileSync(file, 'utf8'), fileName: file });
    }
    const result = await d.decks.importTexts(items);
    result.errors.unshift(...errors);
    return result;
  });
  handle(Channels.decksImportBundled, () => {
    const metaFile = path.join(d.paths.decksDir, 'decks.json');
    const meta = existsSync(metaFile) ? (JSON.parse(readFileSync(metaFile, 'utf8')) as Record<string, { archetype?: string; tags?: string[] }>) : {};
    return d.decks.importTexts(
      bundledDeckFiles(d.paths.decksDir).map((f) => ({ text: readFileSync(f, 'utf8'), fileName: f, ...meta[path.basename(f)] })),
    );
  });
  handle(Channels.decksImportText, (input) => {
    const { text, fileName, name } = parse('decks:importText', input);
    return d.decks.importTexts([{ text, fileName, name }]);
  });
  handle(Channels.decksSaveVersion, (input) => {
    const { deckId, text, notes } = parse('decks:saveVersion', input);
    return d.decks.saveVersion(deckId, text, notes);
  });
  handle(Channels.decksDuplicate, (input) => {
    const { versionId, name } = parse('decks:duplicate', input);
    return d.decks.duplicate(versionId, name);
  });
  handle(Channels.decksUpdateMeta, (input) => {
    const { deckId, ...meta } = parse('decks:updateMeta', input);
    return d.store.decks.updateMeta(deckId, meta);
  });
  handle(Channels.decksArchive, (input) => {
    const { deckId, archived } = parse('decks:archive', input);
    d.store.decks.setArchived(deckId, archived);
  });
  handle(Channels.decksExport, (input, e) => {
    const { versionId } = parse('decks:export', input);
    const detail = d.decks.versionDetail(versionId);
    return saveText(e, `${safeFileName(detail.deck.name)} v${detail.version.versionNumber}.dck`, [{ name: 'Forge deck', extensions: ['dck'] }], () => detail.version.dckText);
  });
  handle(Channels.decksValidate, (input) => d.decks.validate(parse('decks:validate', input).versionId));

  // ------------------------------------------------------------ experiments
  handle(Channels.experimentsList, () => d.store.experiments.list());
  handle(Channels.experimentsGet, (input) => {
    const { experimentId } = parse('experiments:get', input);
    return experimentDetail(d.store, experimentId, d.scheduler.progress(experimentId));
  });
  handle(Channels.experimentsCreate, (input) => {
    const p = parse('experiments:create', input);
    const pairs = experimentPairs(p);
    const versions = [...new Set(pairs.flat())];
    for (const v of versions) {
      if (!d.store.decks.getVersion(v)) throw new Error('Deck version not found');
    }
    const experiment = d.store.experiments.create(
      {
        name: p.name,
        deckVersionIds: versions,
        mode: p.mode,
        gamesPerMatchup: p.games,
        startingPlayer: p.startingPlayer,
        baseSeed: String(p.baseSeed ?? randomInt(1, 2 ** 31 - 1)),
        maxTurns: p.maxTurns ?? undefined,
        timeoutMs: p.gameTimeoutMs,
        workers: p.workers,
        logging: p.logging,
        aiProfileIds: [p.aiProfiles[0], p.aiProfiles[1]],
        batchSize: d.settings().batchSize,
      },
      pairs.map(([a, b]) => ({ deckVersionAId: a, deckVersionBId: b, games: p.games })),
    );
    if (p.start) void d.scheduler.run(experiment.id).catch(() => undefined);
    return experiment;
  });
  handle(Channels.experimentsRerun, (input) => {
    // Same deck versions, settings and seeds: shows how far Forge's results repeat (spec 22, Phase 4).
    const { experimentId } = parse('experiments:rerun', input);
    const original = d.store.experiments.get(experimentId);
    if (!original) throw new Error('Experiment not found');
    const { id: _id, ...config } = original.config;
    const experiment = d.store.experiments.create(
      { ...config, name: `${original.name} (re-run)`, reproduces: original.id },
      d.store.experiments.matchups(experimentId).map((m) => ({ deckVersionAId: m.deckVersionAId, deckVersionBId: m.deckVersionBId, games: m.gamesRequested })),
    );
    void d.scheduler.run(experiment.id).catch(() => undefined);
    return experiment;
  });
  handle(Channels.experimentsFromTemplate, async (input) => {
    const experiment = await createTemplateExperiment({ store: d.store, decks: d.decks, settings: d.settings }, parse('experiments:fromTemplate', input));
    void d.scheduler.run(experiment.id).catch(() => undefined);
    return experiment;
  });
  handle(Channels.experimentsStart, (input) => {
    const { experimentId } = parse('experiments:start', input);
    void d.scheduler.run(experimentId).catch(() => undefined);
  });
  handle(Channels.experimentsCancel, (input) => d.scheduler.cancel(parse('experiments:cancel', input).experimentId));
  handle(Channels.experimentsDelete, (input) => {
    const { experimentId } = parse('experiments:delete', input);
    if (d.scheduler.isActive(experimentId)) throw new Error('Cancel the experiment before deleting it');
    d.store.experiments.delete(experimentId);
  });
  handle(Channels.experimentsResults, (input) => {
    const { experimentId, limit, offset, outcome } = parse('experiments:results', input);
    return d.store.experiments.resultRows(experimentId, { limit, offset, outcome });
  });
  handle(Channels.experimentsExport, (input, e) => {
    const { experimentId, format } = parse('experiments:export', input);
    const experiment = d.store.experiments.get(experimentId);
    if (!experiment) throw new Error('Experiment not found');
    const base = safeFileName(experiment.name);
    return format === 'csv'
      ? saveText(e, `${base}.csv`, [{ name: 'CSV', extensions: ['csv'] }], () => resultsCsv(d.store, experimentId))
      : saveText(e, `${base}.json`, [{ name: 'JSON', extensions: ['json'] }], () => JSON.stringify(experimentJson(d.store, experimentId), null, 2));
  });

  // ------------------------------------------------------------ optimizer
  const optimizationConfig = (raw: Record<string, unknown>) =>
    OptimizationConfigSchema.parse({ ...raw, baseSeed: typeof raw.baseSeed === 'string' && raw.baseSeed !== '' ? raw.baseSeed : String(randomInt(1, 2 ** 31 - 1)) });
  handle(Channels.optimizerList, () => optimizationList(d.store));
  handle(Channels.optimizerGet, (input) => {
    const { optimizationId } = parse('optimizer:get', input);
    return optimizationDetail(d.store, optimizationId, d.optimizer.progress(optimizationId));
  });
  handle(Channels.optimizerPreview, (input) => d.optimizer.preview(parse('optimizer:preview', input)));
  handle(Channels.optimizerCreate, (input) => {
    const p = parse('optimizer:create', input);
    const row = d.optimizer.create(optimizationConfig(p.config));
    if (p.start !== false) void d.optimizer.run(row.id).catch(() => undefined);
    return { id: row.id };
  });
  handle(Channels.optimizerStart, (input) => {
    void d.optimizer.run(parse('optimizer:start', input).optimizationId).catch(() => undefined);
  });
  handle(Channels.optimizerCancel, (input) => d.optimizer.cancel(parse('optimizer:cancel', input).optimizationId));
  handle(Channels.optimizerSave, (input) =>
    d.optimizer.saveRecommendation(parse('optimizer:save', input).optimizationId, (deckId, text, notes) => d.decks.saveVersion(deckId, text, notes)),
  );

  // ------------------------------------------------------------ catalog and cards
  handle(Channels.catalogStatus, () => d.catalog.status);
  handle(Channels.catalogRebuild, async () => {
    void d.catalog.build().catch(() => undefined);
    return d.catalog.status;
  });
  handle(Channels.cardsSearch, (input) => d.store.catalog.search(parse('cards:search', input)));
  handle(Channels.cardsGet, (input) => d.store.catalog.card(parse('cards:get', input).name) ?? null);
  handle(Channels.cardsLookup, (input) => d.store.catalog.lookup(parse('cards:lookup', input).names));
  handle(Channels.cardsSetRole, (input) => {
    const { name, role, present } = parse('cards:setRole', input);
    d.store.catalog.setRoleOverride(name, role, present);
    return d.store.catalog.card(name) ?? null;
  });
  handle(Channels.cardsSets, () => d.store.catalog.sets());

  // ------------------------------------------------------------ collection
  handle(Channels.collectionEntries, (input) => d.store.collection.entries(parse('collection:entries', input)));
  handle(Channels.collectionSummary, () => d.store.collection.summary());
  handle(Channels.collectionAdd, (input) => {
    const p = parse('collection:add', input);
    const resolved = d.store.collection.resolvePrinting(p.name, p.setCode, p.collectorNumber);
    if ('error' in resolved) throw new Error(resolved.error);
    const id = d.store.collection.add({ printingId: resolved.printingId, quantity: p.quantity, condition: p.condition, location: p.location, notes: p.notes });
    d.collectionChanged();
    return { id };
  });
  handle(Channels.collectionUpdate, (input) => {
    const { id, ...patch } = parse('collection:update', input);
    d.store.collection.update(id, patch);
    d.collectionChanged();
  });
  handle(Channels.collectionRemove, (input) => {
    d.store.collection.remove(parse('collection:remove', input).id);
    d.collectionChanged();
  });
  handle(Channels.collectionRemoveMany, (input) => {
    const removed = d.store.collection.removeMany(parse('collection:removeMany', input).ids);
    d.collectionChanged();
    return removed;
  });
  handle(Channels.collectionRestore, (input) => {
    d.store.collection.restore(parse('collection:restore', input).entries);
    d.collectionChanged();
  });
  handle(Channels.collectionUpdateMany, (input) => {
    const { ids, ...patch } = parse('collection:updateMany', input);
    const n = d.store.collection.updateMany(ids, patch);
    d.collectionChanged();
    return n;
  });
  handle(Channels.collectionLocations, () => d.store.collection.locationSummary());
  const importCollection = (text: string, fileName: string | undefined, defaults: { location?: string; condition?: string }) => {
    if (!d.store.catalog.status().ready) throw new Error('The card catalog is still being built. Try again in a moment.');
    const parsed = parseCollection(text, fileName);
    const out = d.store.collection.importRows(parsed.rows, defaults);
    d.collectionChanged();
    return { ...out, cancelled: false, format: parsed.format, parseErrors: parsed.errors };
  };
  handle(Channels.collectionImportFile, async (_input, e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: 'Import collection',
      properties: ['openFile'],
      filters: [
        { name: 'Collection (CSV or text)', extensions: ['csv', 'txt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const file = r.filePaths[0];
    if (r.canceled || !file) return { added: 0, cards: 0, errors: [], cancelled: true, format: null, parseErrors: [] };
    if (statSync(file).size > 20_000_000) throw new Error('File is too large for a collection export');
    return importCollection(readFileSync(file, 'utf8'), file, {});
  });
  handle(Channels.collectionImportText, (input) => {
    const p = parse('collection:importText', input);
    return importCollection(p.text, p.fileName, { location: p.location, condition: p.condition });
  });
  handle(Channels.collectionExport, (_input, e) =>
    saveText(e, 'Mana Lab collection.csv', [{ name: 'CSV', extensions: ['csv'] }], () => collectionCsv(d.store.collection.exportRows())),
  );
  handle(Channels.collectionConflicts, () => d.store.collection.conflicts());
  handle(Channels.collectionDeckAvailability, (input) => d.store.collection.deckAvailability(parse('collection:deckAvailability', input).versionId));
  handle(Channels.collectionDraftAvailability, (input) => {
    const { deckId, cards } = parse('collection:draftAvailability', input);
    return d.store.collection.availability(cards, deckId);
  });
  handle(Channels.imagesPrefetch, async () => {
    if (!d.settings().downloadImages || process.env.MANA_LAB_NO_IMAGE_DOWNLOADS) throw new Error('Image downloads are switched off (Settings → Cards and images)');
    return d.images.prefetch(d.store.collection.imagePrintings(), (p) => d.broadcast({ type: 'images.prefetch', ...p }));
  });
  handle(Channels.imagesClear, () => {
    d.images.clear();
    return d.images.usage();
  });

  // ------------------------------------------------------------ interactive games
  handle(Channels.playStart, (input) => d.games.start(parse('play:start', input)));
  handle(Channels.playSnapshot, () => d.games.snapshot());
  handle(Channels.playSubmit, (input) => d.games.submit(parse('play:submit', input)));
  handle(Channels.playConcede, (input) => d.games.concede(parse('play:concede', input).playerId));
  handle(Channels.playCancel, () => d.games.cancel());
  handle(Channels.playClose, () => d.games.close());
  handle(Channels.playSetStops, (input) => {
    const p = parse('play:setStops', input);
    return d.games.setPriorityStops(p.playerId, p.ownTurn, p.opponentTurn);
  });
  handle(Channels.playSetPlayback, (input) => d.games.setPlayback(parse('play:setPlayback', input)));
  handle(Channels.playHistory, () => d.store.games.list(100));
  handle(Channels.playGameLog, (input) => d.store.games.events(parse('play:gameLog', input).gameId));

  // ------------------------------------------------------------ replays
  handle(Channels.replayGet, (input) => {
    const { kind, id } = parse('replay:get', input);
    return kind === 'played' ? playedReplay(d.store, id) : simulationReplay(d.store, id);
  });
  handle(Channels.replayExport, (input, e) => {
    const p = parse('replay:export', input);
    const safe = p.fileName.replace(/[^\w .()-]+/g, '_');
    return saveText(e, safe.endsWith('.txt') ? safe : `${safe}.txt`, [{ name: 'Text', extensions: ['txt'] }], () => p.text);
  });

  // ------------------------------------------------------------ licenses and notices
  const notices = () =>
    collectNotices({
      outDir: path.join(app.getAppPath(), 'out'),
      licenseFiles: [path.join(process.resourcesPath ?? '', 'LICENSE.txt'), path.resolve(app.getAppPath(), '..', '..', 'LICENSE')],
      engineDirs: [path.dirname(d.paths.engine.bridgeJar), path.resolve(app.getAppPath(), 'build', 'engine')],
      forge: { tag: d.paths.engine.forgePin.tag, commit: d.paths.engine.forgePin.commit },
    });
  handle(Channels.appNotices, () => notices());
  handle(Channels.appExportNotices, (_input, e) => saveText(e, 'Mana Lab notices.txt', [{ name: 'Text', extensions: ['txt'] }], () => noticesText(notices())));

  // ------------------------------------------------------------ data: backup and restore
  handle(Channels.dataBackup, async (_input, e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const stamp = new Date().toISOString().slice(0, 10);
    const options = { defaultPath: path.join(app.getPath('documents'), `mana-lab-backup-${stamp}.sqlite`), filters: [{ name: 'Mana Lab backup', extensions: ['sqlite'] }] };
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (r.canceled || !r.filePath) return { saved: false, path: null, sizeBytes: null };
    if (path.resolve(r.filePath) === path.resolve(d.paths.databaseFile)) throw new Error('Choose a different file than the live database');
    const { sizeBytes } = backupDatabase(d.store, r.filePath);
    return { saved: true, path: r.filePath, sizeBytes };
  });
  handle(Channels.dataRestore, async (_input, e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const options = { defaultPath: app.getPath('documents'), filters: [{ name: 'Mana Lab backup', extensions: ['sqlite'] }], properties: ['openFile' as const] };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const file = r.filePaths[0];
    if (r.canceled || !file) return { restored: false };
    const info = inspectBackup(file);
    if (!info.ok) throw new Error(`This file cannot be restored: ${info.problems.join(' ')}`);
    const c = info.counts;
    const box = {
      type: 'warning' as const,
      buttons: ['Cancel', 'Replace and restart'],
      defaultId: 0,
      cancelId: 0,
      title: 'Restore from backup',
      message: 'Replace all current Mana Lab data with this backup?',
      detail:
        `${path.basename(file)} holds ${c.decks} deck(s) with ${c.versions} version(s), ${c.collectionEntries} collection entr${c.collectionEntries === 1 ? 'y' : 'ies'}, ` +
        `${c.experiments} experiment(s) and ${c.games} played game(s).\n\nRunning experiments and games stop. The current database is kept next to it ` +
        `as before-restore-<time>.sqlite, so this can be undone. Mana Lab restarts afterwards.`,
    };
    const answer = win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box);
    if (answer.response !== 1) return { restored: false };
    await d.restoreAndRestart(file);
    return { restored: true };
  });

  // ------------------------------------------------------------ settings
  handle(Channels.settingsGet, () => d.settings());
  handle(Channels.settingsUpdate, (input) => {
    const patch = parse('settings:update', input);
    const next = AppSettingsSchema.parse({ ...defaultSettings(os.cpus().length), ...d.settings(), ...patch });
    d.saveSettings(next);
    return next;
  });
}
