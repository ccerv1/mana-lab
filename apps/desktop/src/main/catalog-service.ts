import { EventEmitter } from 'node:events';
import { CATALOG_FORMAT_VERSION, type CatalogStatus, type Store } from '@mana-lab/database';
import type { EngineClient } from '@mana-lab/engine-client';

export interface CatalogBuildStatus {
  state: 'missing' | 'building' | 'ready' | 'error';
  /** Cards exported so far / total, while building. */
  done: number;
  total: number;
  message: string | null;
  catalog: CatalogStatus;
}

/**
 * Builds the local card catalog from the pinned Forge engine (cards, printings, sets, role tags)
 * the first time Mana Lab starts and whenever the engine commit changes. Takes ~15 s; search,
 * collection and deck analysis read only the local copy afterwards.
 */
export class CatalogService extends EventEmitter<{ status: [CatalogBuildStatus] }> {
  private building: Promise<CatalogStatus> | null = null;
  private current: CatalogBuildStatus;

  constructor(
    private readonly store: Store,
    private readonly startEngine: () => Promise<EngineClient>,
    private readonly expectedCommit: string,
  ) {
    super();
    const catalog = store.catalog.status();
    this.current = { state: this.isCurrent(catalog) ? 'ready' : 'missing', done: 0, total: 0, message: null, catalog };
  }

  private isCurrent(c: CatalogStatus): boolean {
    return c.ready && c.engineCommit === this.expectedCommit && c.formatVersion >= CATALOG_FORMAT_VERSION;
  }

  get status(): CatalogBuildStatus {
    return this.current;
  }

  private set(patch: Partial<CatalogBuildStatus>): void {
    this.current = { ...this.current, ...patch };
    this.emit('status', this.current);
  }

  /** Builds the catalog unless the stored one matches the engine. */
  ensure(): Promise<CatalogStatus> {
    const c = this.store.catalog.status();
    if (this.isCurrent(c) && !this.building) return Promise.resolve(c);
    return this.build();
  }

  build(): Promise<CatalogStatus> {
    if (this.building) return this.building;
    this.building = (async () => {
      let engine: EngineClient | null = null;
      this.set({ state: 'building', done: 0, total: 0, message: 'Loading the full Forge card database…' });
      try {
        engine = await this.startEngine();
        const caps = engine.capabilities;
        const sets = await engine.sets();
        this.store.catalog.beginImport();
        this.store.catalog.importSets(sets);
        this.set({ message: 'Importing cards…' });
        for (let offset = 0; ; ) {
          const page = await engine.catalogPage(offset, 2000);
          this.store.catalog.importPage(page.cards);
          offset += page.cards.length;
          this.set({ done: offset, total: page.total });
          if (page.cards.length === 0 || offset >= page.total) break;
        }
        const status = this.store.catalog.finishImport({ engineCommit: caps?.forgeCommit ?? this.expectedCommit, engineVersion: caps?.forgeVersion ?? 'unknown' });
        this.set({ state: 'ready', message: null, catalog: status });
        return status;
      } catch (e) {
        this.set({ state: 'error', message: (e as Error).message });
        throw e;
      } finally {
        if (engine) await engine.shutdown().catch(() => engine?.kill());
        this.building = null;
      }
    })();
    return this.building;
  }
}
