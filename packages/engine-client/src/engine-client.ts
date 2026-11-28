import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import readline from 'node:readline';
import { z } from 'zod';
import {
  CardResolutionSchema,
  CardSetSchema,
  CatalogPageSchema,
  type CardSet,
  type CatalogPage,
  CreateGameInputSchema,
  DecisionAckSchema,
  DecisionRejectedSchema,
  DecisionRequestSchema,
  DecisionResponseSchema,
  DeckValidationSchema,
  EngineCapabilitiesSchema,
  EngineHealthSchema,
  EngineNotificationSchema,
  EngineResponseSchema,
  GameCompletedSchema,
  GameDescriptionSchema,
  GameEventSchema,
  GameMessageSchema,
  GameRevealSchema,
  GameStateChangedSchema,
  GameStateSchema,
  SimulationBatchInputSchema,
  SimulationGameResultSchema,
  SimulationStatusSchema,
  type CardResolution,
  type CreateGameInput,
  type DecisionRequest,
  type DecisionResponse,
  type DeckValidation,
  type EngineCapabilities,
  type EngineHealth,
  type GameCompleted,
  type GameDescription,
  type GameEvent,
  type GameReveal,
  type GameState,
  type SimulationBatchInput,
  type SimulationGameResult,
  type SimulationStatus,
} from '@mana-lab/domain';

export interface EngineClientOptions {
  /** Path to the java executable (a bundled runtime in production). */
  javaPath?: string;
  /** The shaded bridge jar (engine/bridge/target/mana-lab-bridge.jar). */
  bridgeJar: string;
  /** Forge's asset directory, the one containing res/ (engine/forge/forge-gui/). */
  forgeAssetsDir: string;
  /** Private home directory for Forge's preferences and caches, isolated from any Forge install. */
  forgeHome: string;
  heapMb?: number;
  lazyCardScripts?: boolean;
  initTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Receives the bridge's stderr (diagnostics, never protocol). */
  onLog?: (line: string) => void;
}

export class EngineRequestError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${method} failed (${code}): ${message}`);
    this.name = 'EngineRequestError';
  }
}

export class EngineExitedError extends Error {
  constructor(
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    message?: string,
  ) {
    super(message ?? `engine process exited (code ${exitCode}, signal ${signal})`);
    this.name = 'EngineExitedError';
  }
}

export class EngineProtocolError extends Error {
  constructor(message: string, readonly raw?: string) {
    super(message);
    this.name = 'EngineProtocolError';
  }
}

/** Notifications from the bridge, after validation. */
export interface EngineEvents {
  'engine.ready': [EngineCapabilities];
  'game.stateChanged': [{ gameId: string; state: GameState }];
  'game.decisionRequested': [DecisionRequest];
  'game.decisionRejected': [z.infer<typeof DecisionRejectedSchema>];
  'game.event': [GameEvent];
  'game.completed': [GameCompleted];
  'game.message': [z.infer<typeof GameMessageSchema>];
  'game.reveal': [GameReveal];
  'simulation.progress': [SimulationStatus];
  'simulation.gameCompleted': [SimulationGameResult];
  'simulation.completed': [SimulationStatus];
  'protocolError': [EngineProtocolError];
  'exit': [EngineExitedError];
}

const NOTIFICATION_SCHEMAS: Partial<Record<keyof EngineEvents, z.ZodType>> = {
  'engine.ready': EngineCapabilitiesSchema,
  'game.stateChanged': GameStateChangedSchema,
  'game.decisionRequested': DecisionRequestSchema,
  'game.decisionRejected': DecisionRejectedSchema,
  'game.event': GameEventSchema,
  'game.completed': GameCompletedSchema,
  'game.message': GameMessageSchema,
  'game.reveal': GameRevealSchema,
  'simulation.progress': SimulationStatusSchema,
  'simulation.gameCompleted': SimulationGameResultSchema,
  'simulation.completed': SimulationStatusSchema,
};

interface Pending {
  method: string;
  schema: z.ZodType;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * A running bridge process speaking newline-delimited JSON-RPC over stdio.
 *
 * Every response and notification is validated with the shared Zod schemas; anything malformed is
 * surfaced as a protocol error rather than trusted. The process is spawned with an argument array
 * (no shell) and is killed if it does not shut down within the grace period.
 */
export class EngineClient extends EventEmitter<EngineEvents> {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private exited: EngineExitedError | null = null;
  capabilities: EngineCapabilities | null = null;

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: EngineClientOptions,
  ) {
    super();
    readline.createInterface({ input: child.stdout }).on('line', (line) => this.onLine(line));
    readline.createInterface({ input: child.stderr }).on('line', (line) => options.onLog?.(line));
    child.on('exit', (code, signal) => {
      if (this.exited) return; // already reported (could not be started)
      this.exited = new EngineExitedError(code, signal);
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(this.exited);
        this.pending.delete(id);
      }
      this.emit('exit', this.exited);
    });
    child.on('error', (err) => {
      options.onLog?.(`[engine-client] spawn error: ${err.message}`);
      // A process that could not be started may never emit 'exit': fail pending requests now.
      if (this.exited) return;
      this.exited = new EngineExitedError(null, null, `Java could not be started: ${err.message}`);
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(this.exited);
        this.pending.delete(id);
      }
      this.emit('exit', this.exited);
    });
  }

  /** Spawns the bridge and initializes Forge. Resolves once the card database is loaded. */
  static async start(options: EngineClientOptions): Promise<EngineClient> {
    mkdirSync(options.forgeHome, { recursive: true });
    const args = [
      `-Xmx${options.heapMb ?? 2048}m`,
      '-Djava.awt.headless=true',
      '-Dfile.encoding=UTF-8',
      // Forge derives its preference/cache directories from user.home; keep them private to Mana Lab.
      `-Duser.home=${options.forgeHome}`,
      '-jar',
      options.bridgeJar,
    ];
    const child = spawn(options.javaPath ?? 'java', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const client = new EngineClient(child, options);
    try {
      client.capabilities = await client.request(
        'engine.initialize',
        { assetsDir: options.forgeAssetsDir, lazyCardScripts: options.lazyCardScripts ?? true },
        EngineCapabilitiesSchema,
        options.initTimeoutMs ?? 120_000,
      );
    } catch (e) {
      client.kill();
      throw e;
    }
    return client;
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get isAlive(): boolean {
    return this.exited === null;
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.emit('protocolError', new EngineProtocolError('non-JSON line on protocol channel', line));
      return;
    }
    const asResponse = EngineResponseSchema.safeParse(raw);
    if (asResponse.success && ('result' in (raw as object) || 'error' in (raw as object))) {
      if (asResponse.data.id === null) {
        // The engine could not attribute an error to a request (e.g. it received unparsable input).
        this.emit('protocolError', new EngineProtocolError(`engine reported: ${asResponse.data.error?.message ?? 'error'}`, line));
        return;
      }
      const id = typeof asResponse.data.id === 'number' ? asResponse.data.id : Number.NaN;
      const p = this.pending.get(id);
      if (!p) {
        this.emit('protocolError', new EngineProtocolError(`response for unknown request id ${String(asResponse.data.id)}`, line));
        return;
      }
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (asResponse.data.error) {
        const err = asResponse.data.error;
        p.reject(new EngineRequestError(p.method, err.code, err.message, err.data));
        return;
      }
      const parsed = p.schema.safeParse(asResponse.data.result);
      if (!parsed.success) {
        p.reject(new EngineProtocolError(`invalid result for ${p.method}: ${parsed.error.message}`, line));
        return;
      }
      p.resolve(parsed.data);
      return;
    }
    const asNotification = EngineNotificationSchema.safeParse(raw);
    if (!asNotification.success) {
      this.emit('protocolError', new EngineProtocolError('unrecognised message', line));
      return;
    }
    const method = asNotification.data.method as keyof EngineEvents;
    const schema = NOTIFICATION_SCHEMAS[method];
    if (!schema) {
      this.emit('protocolError', new EngineProtocolError(`unknown notification ${method}`, line));
      return;
    }
    const parsed = schema.safeParse(asNotification.data.params);
    if (!parsed.success) {
      this.emit('protocolError', new EngineProtocolError(`invalid ${method}: ${parsed.error.message}`, line));
      return;
    }
    (this.emit as (event: string, ...args: unknown[]) => boolean)(method, parsed.data);
  }

  /** Sends a request and validates its result. */
  request<S extends z.ZodType>(method: string, params: unknown, schema: S, timeoutMs?: number): Promise<z.infer<S>> {
    if (this.exited) {
      return Promise.reject(this.exited);
    }
    const id = this.nextId++;
    return new Promise<z.infer<S>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new EngineRequestError(method, -1, `timed out after ${timeoutMs ?? this.options.requestTimeoutMs ?? 30_000} ms`));
      }, timeoutMs ?? this.options.requestTimeoutMs ?? 30_000);
      this.pending.set(id, { method, schema, resolve: resolve as (v: unknown) => void, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  /**
   * Writes one raw line to the protocol channel. Only for protocol robustness tests; never send
   * user-controlled text through this.
   */
  writeRawLine(line: string): void {
    this.child.stdin.write(`${line.replace(/\r?\n/g, ' ')}\n`);
  }

  // ---------------------------------------------------------------- engine

  health(): Promise<EngineHealth> {
    return this.request('engine.health', {}, EngineHealthSchema);
  }

  validateDeck(dck: string): Promise<DeckValidation> {
    return this.request('decks.validate', { deck: dck }, DeckValidationSchema);
  }

  resolveCards(names: string[]): Promise<CardResolution[]> {
    return this.request('cards.resolve', { names }, z.array(CardResolutionSchema));
  }

  /** One page of Forge's card catalog. Requires an engine started with lazyCardScripts: false. */
  catalogPage(offset: number, limit: number): Promise<CatalogPage> {
    return this.request('cards.catalog', { offset, limit }, CatalogPageSchema, 120_000);
  }

  sets(): Promise<CardSet[]> {
    return this.request('cards.sets', {}, z.object({ sets: z.array(CardSetSchema) }), 60_000).then((r) => r.sets);
  }

  // ---------------------------------------------------------------- games

  createGame(input: CreateGameInput): Promise<GameDescription> {
    return this.request('game.create', CreateGameInputSchema.parse(input), GameDescriptionSchema, 60_000);
  }

  startGame(gameId: string): Promise<GameDescription> {
    return this.request('game.start', { gameId }, GameDescriptionSchema);
  }

  getState(gameId: string, viewer?: string): Promise<GameState> {
    return this.request('game.getState', viewer ? { gameId, viewer } : { gameId }, GameStateSchema);
  }

  submitDecision(gameId: string, response: DecisionResponse): Promise<z.infer<typeof DecisionAckSchema>> {
    return this.request('game.submitDecision', { gameId, response: DecisionResponseSchema.parse(response) }, DecisionAckSchema);
  }

  concede(gameId: string, playerId: string): Promise<unknown> {
    return this.request('game.concede', { gameId, playerId }, z.unknown());
  }

  cancelGame(gameId: string): Promise<unknown> {
    return this.request('game.cancel', { gameId }, z.unknown());
  }

  /**
   * Replaces the board with a Forge game state (Forge's puzzle format; "human" = seat 0, "ai" =
   * seat 1). Only while a human player holds priority. For regression scenarios and tests.
   */
  setupState(gameId: string, state: string): Promise<{ applied: boolean }> {
    return this.request('game.setupState', { gameId, state }, z.object({ applied: z.boolean() }), 60_000);
  }

  /** Phases in which Forge gives this human player priority (Forge PhaseType names, e.g. MAIN1). */
  setPriorityStops(gameId: string, playerId: string, ownTurn: string[], opponentTurn: string[]): Promise<GameDescription> {
    return this.request('game.setPriorityStops', { gameId, playerId, ownTurn, opponentTurn }, GameDescriptionSchema);
  }

  setPlayback(gameId: string, playback: { paused?: boolean; delayMs?: number; step?: boolean }) {
    return this.request('game.setPlayback', { gameId, ...playback }, z.object({ paused: z.boolean(), delayMs: z.number() }));
  }

  // ---------------------------------------------------------------- simulations

  startSimulation(input: SimulationBatchInput): Promise<SimulationStatus> {
    return this.request('simulation.start', SimulationBatchInputSchema.parse(input), SimulationStatusSchema, 60_000);
  }

  cancelSimulation(simulationId: string): Promise<SimulationStatus> {
    return this.request('simulation.cancel', { simulationId }, SimulationStatusSchema);
  }

  simulationStatus(simulationId: string): Promise<SimulationStatus> {
    return this.request('simulation.getStatus', { simulationId }, SimulationStatusSchema);
  }

  /** Runs one batch to completion, collecting per-game results. */
  async runSimulation(
    input: SimulationBatchInput,
    onGame?: (r: SimulationGameResult) => void,
  ): Promise<{ status: SimulationStatus; results: SimulationGameResult[] }> {
    const id = input.simulationId ?? `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const results: SimulationGameResult[] = [];
    // A failing callback (e.g. the database cannot be written) must not throw out of the protocol
    // reader: the batch is cancelled and the run rejects with that error.
    let callbackError: unknown = null;
    const onResult = (r: SimulationGameResult) => {
      if (r.simulationId !== id) return;
      results.push(r);
      try {
        onGame?.(r);
      } catch (e) {
        if (callbackError === null) {
          callbackError = e;
          void this.cancelSimulation(id).catch(() => undefined);
        }
      }
    };
    this.on('simulation.gameCompleted', onResult);
    try {
      const done = new Promise<SimulationStatus>((resolve, reject) => {
        const onDone = (s: SimulationStatus) => {
          if (s.simulationId === id) {
            this.off('simulation.completed', onDone);
            this.off('exit', onExit);
            resolve(s);
          }
        };
        const onExit = (e: EngineExitedError) => {
          this.off('simulation.completed', onDone);
          reject(e);
        };
        this.on('simulation.completed', onDone);
        this.once('exit', onExit);
      });
      await this.startSimulation({ ...input, simulationId: id });
      const status = await done;
      if (callbackError !== null) throw callbackError;
      return { status, results };
    } finally {
      this.off('simulation.gameCompleted', onResult);
    }
  }

  // ---------------------------------------------------------------- lifecycle

  /** Asks the bridge to stop; kills it if it has not exited within graceMs. */
  async shutdown(graceMs = 3_000): Promise<void> {
    if (this.exited) return;
    const exited = new Promise<void>((resolve) => this.once('exit', () => resolve()));
    try {
      await this.request('engine.shutdown', {}, z.unknown(), graceMs);
    } catch {
      // fall through to the kill below
    }
    const timer = setTimeout(() => this.kill(), graceMs);
    await exited;
    clearTimeout(timer);
  }

  kill(): void {
    if (!this.exited) {
      this.child.kill('SIGKILL');
    }
  }
}
