import { contextBridge, ipcRenderer } from 'electron';
import type { AppEvent, ManaLabApi } from '../shared/api.js';
import { Channels } from '../shared/channels.js';

/**
 * The renderer's only bridge to the app: a fixed set of invoke channels, no filesystem, shell or
 * process access (spec 17.1). Inputs are validated again in the main process.
 */
const call =
  <T>(channel: string) =>
  (input?: unknown): Promise<T> =>
    ipcRenderer.invoke(channel, input) as Promise<T>;

const api: ManaLabApi = {
  app: { info: call(Channels.appInfo), notices: call(Channels.appNotices), exportNotices: call(Channels.appExportNotices) },
  engine: { status: call(Channels.engineStatus), start: call(Channels.engineStart) },
  decks: {
    list: call(Channels.decksList),
    get: call(Channels.decksGet),
    version: call(Channels.decksVersion),
    importFiles: call(Channels.decksImportFiles),
    importBundled: call(Channels.decksImportBundled),
    importText: call(Channels.decksImportText),
    saveVersion: call(Channels.decksSaveVersion),
    duplicate: call(Channels.decksDuplicate),
    updateMeta: call(Channels.decksUpdateMeta),
    archive: call(Channels.decksArchive),
    exportDck: call(Channels.decksExport),
    validate: call(Channels.decksValidate),
  },
  experiments: {
    list: call(Channels.experimentsList),
    get: call(Channels.experimentsGet),
    create: call(Channels.experimentsCreate),
    start: call(Channels.experimentsStart),
    rerun: call(Channels.experimentsRerun),
    fromTemplate: call(Channels.experimentsFromTemplate),
    cancel: call(Channels.experimentsCancel),
    delete: call(Channels.experimentsDelete),
    results: call(Channels.experimentsResults),
    exportResults: call(Channels.experimentsExport),
  },
  catalog: { status: call(Channels.catalogStatus), rebuild: call(Channels.catalogRebuild) },
  cards: {
    search: call(Channels.cardsSearch),
    get: call(Channels.cardsGet),
    lookup: call(Channels.cardsLookup),
    setRole: call(Channels.cardsSetRole),
    sets: call(Channels.cardsSets),
  },
  collection: {
    entries: call(Channels.collectionEntries),
    summary: call(Channels.collectionSummary),
    add: call(Channels.collectionAdd),
    update: call(Channels.collectionUpdate),
    remove: call(Channels.collectionRemove),
    removeMany: call(Channels.collectionRemoveMany),
    restore: call(Channels.collectionRestore),
    updateMany: call(Channels.collectionUpdateMany),
    locations: call(Channels.collectionLocations),
    importFile: call(Channels.collectionImportFile),
    importText: call(Channels.collectionImportText),
    exportCsv: call(Channels.collectionExport),
    conflicts: call(Channels.collectionConflicts),
    deckAvailability: call(Channels.collectionDeckAvailability),
    draftAvailability: call(Channels.collectionDraftAvailability),
  },
  optimizer: {
    list: call(Channels.optimizerList),
    get: call(Channels.optimizerGet),
    preview: call(Channels.optimizerPreview),
    create: call(Channels.optimizerCreate),
    start: call(Channels.optimizerStart),
    cancel: call(Channels.optimizerCancel),
    save: call(Channels.optimizerSave),
  },
  images: { clear: call(Channels.imagesClear), prefetch: call(Channels.imagesPrefetch) },
  play: {
    start: call(Channels.playStart),
    snapshot: call(Channels.playSnapshot),
    submit: call(Channels.playSubmit),
    concede: call(Channels.playConcede),
    cancel: call(Channels.playCancel),
    close: call(Channels.playClose),
    setStops: call(Channels.playSetStops),
    setPlayback: call(Channels.playSetPlayback),
    history: call(Channels.playHistory),
    gameLog: call(Channels.playGameLog),
  },
  replay: { get: call(Channels.replayGet), exportText: call(Channels.replayExport) },
  data: { backup: call(Channels.dataBackup), restore: call(Channels.dataRestore) },
  settings: { get: call(Channels.settingsGet), update: call(Channels.settingsUpdate) },
  onEvent(listener: (event: AppEvent) => void) {
    const wrapped = (_e: Electron.IpcRendererEvent, event: AppEvent) => listener(event);
    ipcRenderer.on(Channels.event, wrapped);
    return () => {
      ipcRenderer.removeListener(Channels.event, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('manaLab', api);
