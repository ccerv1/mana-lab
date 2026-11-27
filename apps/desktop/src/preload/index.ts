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
  app: { info: call(Channels.appInfo) },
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
    cancel: call(Channels.experimentsCancel),
    delete: call(Channels.experimentsDelete),
    results: call(Channels.experimentsResults),
    exportResults: call(Channels.experimentsExport),
  },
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
