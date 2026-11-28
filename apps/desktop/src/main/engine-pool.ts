import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import path from 'node:path';
import { EngineClient, missingArtifacts, type EnginePaths } from '@mana-lab/engine-client';
import type { EngineStatus } from '../shared/api.js';

export interface EnginePoolOptions {
  paths: EnginePaths;
  javaPath: () => string;
  /** Root for per-process Forge home directories (Forge writes profile files under user.home). */
  forgeHomeRoot: string;
  logDir: string;
  onStatus?: (status: EngineStatus) => void;
}

/** Starts simulation workers on demand. Implemented by EnginePool; replaceable in tests. */
export interface WorkerFactory {
  startWorker(index: number, heapMb: number): Promise<EngineClient>;
  stopWorker(client: EngineClient): Promise<void>;
}

/**
 * Owns every engine process (spec 4.4 / 17.3): one "utility" engine for deck validation and card
 * metadata, plus simulation workers. Each process has a private Forge home and a log file; all of
 * them are shut down (and killed if needed) when the app quits.
 */
export class EnginePool implements WorkerFactory {
  private utility: Promise<EngineClient> | null = null;
  private readonly workers = new Set<EngineClient>();
  private readonly gameEngines = new Set<EngineClient>();
  private readonly logs = new Map<EngineClient, WriteStream>();
  private current: EngineStatus = { state: 'stopped', message: null, capabilities: null, activeWorkers: 0 };
  private closing = false;

  constructor(private readonly options: EnginePoolOptions) {
    mkdirSync(options.logDir, { recursive: true });
  }

  get status(): EngineStatus {
    return { ...this.current, activeWorkers: this.workers.size };
  }

  private setStatus(patch: Partial<EngineStatus>): void {
    this.current = { ...this.current, ...patch };
    this.options.onStatus?.(this.status);
  }

  missing(): string[] {
    return missingArtifacts(this.options.paths);
  }

  private async spawn(name: string, heapMb: number, lazyCardScripts = true): Promise<EngineClient> {
    const missing = this.missing();
    if (missing.length > 0) {
      throw new Error(`Engine files not found: ${missing.join(', ')}. Run "pnpm engine:build".`);
    }
    const log = createWriteStream(path.join(this.options.logDir, `engine-${name}.log`), { flags: 'a' });
    log.write(`\n--- ${new Date().toISOString()} starting ${name} ---\n`);
    try {
      const client = await EngineClient.start({
        javaPath: this.options.javaPath(),
        bridgeJar: this.options.paths.bridgeJar,
        forgeAssetsDir: this.options.paths.forgeAssetsDir,
        forgeHome: path.join(this.options.forgeHomeRoot, name),
        heapMb,
        lazyCardScripts,
        onLog: (line) => log.write(`${line}\n`),
      });
      this.logs.set(client, log);
      client.once('exit', () => {
        log.end(`--- exited ---\n`);
        this.logs.delete(client);
      });
      return client;
    } catch (e) {
      log.end(`--- failed: ${(e as Error).message} ---\n`);
      throw explainSpawnError(e, this.options.javaPath());
    }
  }

  /** The long-lived utility engine, started lazily and restarted if it died. */
  utilityClient(): Promise<EngineClient> {
    if (this.closing) return Promise.reject(new Error('Mana Lab is shutting down'));
    if (this.utility) {
      return this.utility.then((c) => (c.isAlive ? c : this.restartUtility()));
    }
    return this.restartUtility();
  }

  private restartUtility(): Promise<EngineClient> {
    this.setStatus({ state: 'starting', message: 'Loading the Forge card database…' });
    this.utility = this.spawn('utility', 1024).then(
      (client) => {
        this.setStatus({ state: 'ready', message: null, capabilities: client.capabilities });
        client.once('exit', (e) => {
          if (!this.closing) this.setStatus({ state: 'stopped', message: `Engine exited (${e.exitCode ?? e.signal})` });
        });
        return client;
      },
      (e: Error) => {
        this.utility = null;
        this.setStatus({ state: 'error', message: e.message });
        throw e;
      },
    );
    return this.utility;
  }

  async startWorker(index: number, heapMb: number): Promise<EngineClient> {
    if (this.closing) throw new Error('Mana Lab is shutting down');
    const client = await this.spawn(`worker-${index}`, heapMb);
    this.workers.add(client);
    client.once('exit', () => {
      this.workers.delete(client);
      this.options.onStatus?.(this.status);
    });
    this.options.onStatus?.(this.status);
    if (this.current.capabilities === null) this.setStatus({ capabilities: client.capabilities });
    return client;
  }

  /** A short-lived engine with the full card database loaded, for exporting the catalog. */
  async startCatalogEngine(): Promise<EngineClient> {
    if (this.closing) throw new Error('Mana Lab is shutting down');
    return this.spawn('catalog', 1536, false);
  }

  /** A dedicated engine for one interactive game (one game per Forge process). */
  async startGameEngine(): Promise<EngineClient> {
    if (this.closing) throw new Error('Mana Lab is shutting down');
    const client = await this.spawn('game', 1536);
    this.gameEngines.add(client);
    client.once('exit', () => this.gameEngines.delete(client));
    if (this.current.capabilities === null) this.setStatus({ capabilities: client.capabilities });
    return client;
  }

  async stopGameEngine(client: EngineClient): Promise<void> {
    this.gameEngines.delete(client);
    await client.shutdown(3_000);
  }

  async stopWorker(client: EngineClient): Promise<void> {
    this.workers.delete(client);
    await client.shutdown(3_000);
    this.options.onStatus?.(this.status);
  }

  /** Stops every engine process; nothing is left running after the app exits. */
  async shutdown(): Promise<void> {
    this.closing = true;
    const all = [...this.workers, ...this.gameEngines];
    if (this.utility) {
      all.push(await this.utility.catch(() => null as unknown as EngineClient));
    }
    await Promise.all(all.filter(Boolean).map((c) => c.shutdown(3_000).catch(() => c.kill())));
    this.workers.clear();
    this.gameEngines.clear();
    this.utility = null;
  }
}

function explainSpawnError(e: unknown, javaPath: string): Error {
  const err = e as NodeJS.ErrnoException & { message: string };
  if (err.code === 'ENOENT' || /spawn .*ENOENT/.test(err.message) || /exited \(code (1|127)/.test(err.message)) {
    return new Error(
      `Could not start the Forge engine with "${javaPath}". Mana Lab needs Java 17 or newer; install a JDK or set the Java path in Settings. (${err.message})`,
    );
  }
  return err instanceof Error ? err : new Error(String(e));
}
