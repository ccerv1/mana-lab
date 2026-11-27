import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Store } from '@mana-lab/database';
import { Channels, Inputs, type AppInfo, type DeckDetail, type ExportResult } from '../shared/api.js';
import { AppSettingsSchema, defaultSettings, type AppSettings } from '../shared/settings.js';
import type { DeckService } from './deck-service.js';
import type { EnginePool } from './engine-pool.js';
import type { ExperimentScheduler } from './experiment-scheduler.js';
import { bundledDeckFiles, type AppPaths } from './paths.js';
import { experimentDetail, experimentJson, resultsCsv, safeFileName } from './reports.js';

export interface IpcDeps {
  store: Store;
  paths: AppPaths;
  pool: EnginePool;
  decks: DeckService;
  scheduler: ExperimentScheduler;
  settings: () => AppSettings;
  saveSettings: (s: AppSettings) => void;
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
    bundledDecks: bundledDeckFiles(d.paths.decksDir).map((f) => path.basename(f)),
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
    for (const v of [p.deckVersionAId, p.deckVersionBId]) {
      if (!d.store.decks.getVersion(v)) throw new Error('Deck version not found');
    }
    const experiment = d.store.experiments.create(
      {
        name: p.name,
        deckVersionIds: [p.deckVersionAId, p.deckVersionBId],
        mode: 'head_to_head',
        gamesPerMatchup: p.games,
        startingPlayer: p.startingPlayer,
        baseSeed: String(p.baseSeed ?? randomInt(1, 2 ** 31 - 1)),
        maxTurns: p.maxTurns ?? undefined,
        timeoutMs: p.gameTimeoutMs,
        workers: p.workers,
        logging: 'summary',
        aiProfileIds: [p.aiProfiles[0], p.aiProfiles[1]],
        batchSize: d.settings().batchSize,
      },
      [{ deckVersionAId: p.deckVersionAId, deckVersionBId: p.deckVersionBId, games: p.games }],
    );
    if (p.start) void d.scheduler.run(experiment.id).catch(() => undefined);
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

  // ------------------------------------------------------------ settings
  handle(Channels.settingsGet, () => d.settings());
  handle(Channels.settingsUpdate, (input) => {
    const patch = parse('settings:update', input);
    const next = AppSettingsSchema.parse({ ...defaultSettings(os.cpus().length), ...d.settings(), ...patch });
    d.saveSettings(next);
    return next;
  });
}
