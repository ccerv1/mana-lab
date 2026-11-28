import { EventEmitter } from 'node:events';
import type { ExperimentStatus, MatchupRow, Store } from '@mana-lab/database';
import type { SimulationGameResult, SimulationOutcome } from '@mana-lab/domain';
import type { EngineClient } from '@mana-lab/engine-client';
import type { ExperimentProgress } from '../shared/api.js';
import type { WorkerFactory } from './engine-pool.js';

export interface SchedulerOptions {
  batchSize: () => number;
  heapMbPerWorker: () => number;
  /** How many times a range of games is attempted before it is reported as failed. */
  maxAttempts?: number;
  progressIntervalMs?: number;
}

interface Batch {
  matchup: MatchupRow;
  start: number;
  count: number;
  attempt: number;
}

interface ActiveRun {
  experimentId: string;
  queue: Batch[];
  workers: Map<number, { client: EngineClient; simulationId: string | null }>;
  cancelled: boolean;
  interrupted: boolean;
  /** A failure that stops the whole run (e.g. results can no longer be saved). */
  fatal: string | null;
  failures: string[];
  totalGames: number;
  recordedGames: number;
  outcomes: Partial<Record<SimulationOutcome, number>>;
  winsA: number;
  winsB: number;
  sessionGames: number;
  sessionStart: number;
  lastEmit: number;
  message: string | null;
  done: Promise<ExperimentStatus>;
}

export interface SchedulerEvents {
  progress: [ExperimentProgress];
  finished: [{ experimentId: string; status: ExperimentStatus; error: string | null }];
}

/** Groups sorted game indices into contiguous batches of at most batchSize games. */
export function batchesFromIndices(matchup: MatchupRow, indices: readonly number[], batchSize: number, attempt = 1): Batch[] {
  const batches: Batch[] = [];
  let i = 0;
  while (i < indices.length) {
    const start = indices[i]!;
    let count = 1;
    while (i + count < indices.length && count < batchSize && indices[i + count] === start + count) count++;
    batches.push({ matchup, start, count, attempt });
    i += count;
  }
  return batches;
}

/** Splits the game indices still missing for a matchup into contiguous batches. */
export function planBatches(matchup: MatchupRow, recorded: ReadonlySet<number>, batchSize: number): Batch[] {
  const missing: number[] = [];
  for (let i = 0; i < matchup.gamesRequested; i++) {
    if (!recorded.has(i)) missing.push(i);
  }
  return batchesFromIndices(matchup, missing, batchSize);
}

/**
 * Runs experiments on engine workers (spec 11.3).
 *
 * - An experiment's matchups are expanded into batches of contiguous game indices; game i always
 *   gets the same seed and starting seat, so retries and resumes are consistent.
 * - Every finished game is persisted in its own transaction as it arrives.
 * - A worker that crashes or reports itself unhealthy is replaced; its missing games are retried.
 * - Cancellation stops all workers; anything already recorded is kept, and a resume runs only the
 *   missing games.
 */
export class ExperimentScheduler extends EventEmitter<SchedulerEvents> {
  private readonly active = new Map<string, ActiveRun>();

  constructor(
    private readonly store: Store,
    private readonly workers: WorkerFactory,
    private readonly options: SchedulerOptions,
  ) {
    super();
  }

  isActive(experimentId: string): boolean {
    return this.active.has(experimentId);
  }

  progress(experimentId: string): ExperimentProgress | null {
    const run = this.active.get(experimentId);
    return run ? this.snapshot(run, 'running') : null;
  }

  /** Starts or resumes an experiment. Resolves with the final status. */
  run(experimentId: string): Promise<ExperimentStatus> {
    const existing = this.active.get(experimentId);
    if (existing) return existing.done;
    const experiment = this.store.experiments.get(experimentId);
    if (!experiment) return Promise.reject(new Error('Experiment not found'));

    const matchups = this.store.experiments.matchups(experimentId);
    const batchSize = experiment.config.batchSize ?? this.options.batchSize();
    const queue: Batch[] = [];
    let total = 0;
    for (const m of matchups) {
      total += m.gamesRequested;
      queue.push(...planBatches(m, this.store.experiments.completedIndices(m.id), batchSize));
    }
    const counts = this.store.experiments.counts(experimentId);
    const run: ActiveRun = {
      experimentId,
      queue,
      workers: new Map(),
      cancelled: false,
      interrupted: false,
      fatal: null,
      failures: [],
      totalGames: total,
      recordedGames: counts.gamesRecorded,
      outcomes: { ...counts.outcomes },
      winsA: counts.winsA,
      winsB: counts.winsB,
      sessionGames: 0,
      sessionStart: Date.now(),
      lastEmit: 0,
      message: null,
      done: Promise.resolve('running'),
    };
    run.done = this.execute(run, experiment.config.workers, !experiment.startedAt);
    this.active.set(experimentId, run);
    return run.done;
  }

  private async execute(run: ActiveRun, requestedWorkers: number, firstStart: boolean): Promise<ExperimentStatus> {
    const id = run.experimentId;
    let status: ExperimentStatus;
    let error: string | null = null;
    try {
      this.store.experiments.setStatus(id, 'running', { started: firstStart, error: null });
      this.emitProgress(run, true);
      if (run.queue.length > 0) {
        const n = Math.max(1, Math.min(requestedWorkers, run.queue.length));
        run.message = `Starting ${n} engine worker${n === 1 ? '' : 's'}…`;
        this.emitProgress(run, true);
        // allSettled: a worker that cannot start leaves its batches to the others.
        const loops = await Promise.allSettled(Array.from({ length: n }, (_, i) => this.workerLoop(run, i)));
        const errors = [...new Set(loops.flatMap((l) => (l.status === 'rejected' ? [(l.reason as Error).message] : [])))];
        if (errors.length > 0 && run.queue.length > 0 && !run.cancelled) {
          run.failures.push(`${run.queue.reduce((k, b) => k + b.count, 0)} game(s) not run: ${errors.join('; ')}`);
        }
      }
      if (run.fatal) {
        status = 'failed';
        error = run.fatal;
      } else if (run.interrupted) {
        status = 'interrupted';
      } else if (run.cancelled) {
        status = 'cancelled';
      } else if (run.failures.length > 0) {
        status = 'failed';
        error = run.failures.join('; ');
      } else {
        status = 'completed';
      }
    } catch (e) {
      status = 'failed';
      error = (e as Error).message;
    }
    this.store.experiments.setStatus(id, status, { completed: status !== 'interrupted', error });
    run.message = error;
    this.emitProgress(run, true, status);
    this.active.delete(id);
    this.emit('finished', { experimentId: id, status, error });
    return status;
  }

  private async workerLoop(run: ActiveRun, index: number): Promise<void> {
    const maxAttempts = this.options.maxAttempts ?? 2;
    const experiment = this.store.experiments.get(run.experimentId)!;
    const cfg = experiment.config;
    let client: EngineClient | null = null;
    try {
      while (!run.cancelled) {
        const batch = run.queue.shift();
        if (!batch) break;
        if (!client || !client.isAlive) {
          try {
            client = await this.workers.startWorker(index, this.options.heapMbPerWorker());
          } catch (e) {
            run.queue.unshift(batch);
            throw e;
          }
          run.workers.set(index, { client, simulationId: null });
          run.message = null;
          const caps = client.capabilities;
          if (caps && !experiment.engineCommit) {
            this.store.experiments.setStatus(run.experimentId, 'running', { engineVersion: caps.forgeVersion, engineCommit: caps.forgeCommit });
          }
          if (run.cancelled) {
            run.queue.unshift(batch);
            break;
          }
        }
        await this.runBatch(run, index, client, batch, cfg, maxAttempts);
        if (client && !client.isAlive) {
          client = null;
        }
      }
    } finally {
      run.workers.delete(index);
      if (client) await this.workers.stopWorker(client).catch(() => {});
      this.emitProgress(run, true);
    }
  }

  private async runBatch(
    run: ActiveRun,
    index: number,
    client: EngineClient,
    batch: Batch,
    cfg: NonNullable<ReturnType<Store['experiments']['get']>>['config'],
    maxAttempts: number,
  ): Promise<void> {
    const { matchup } = batch;
    const commit = client.capabilities?.forgeCommit ?? 'unknown';
    const dckA = this.store.decks.getVersion(matchup.deckVersionAId)?.dckText;
    const dckB = this.store.decks.getVersion(matchup.deckVersionBId)?.dckText;
    if (!dckA || !dckB) throw new Error('A deck version of this experiment no longer exists');
    const runId = this.store.experiments.createRun({
      experimentId: run.experimentId,
      matchupId: matchup.id,
      workerIndex: index,
      start: batch.start,
      count: batch.count,
      attempt: batch.attempt,
      engineCommit: commit,
    });
    const simulationId = `${run.experimentId}:${matchup.position}:${batch.start}:${batch.attempt}`;
    run.workers.set(index, { client, simulationId });
    let error: string | null = null;
    let healthy = true;
    try {
      const { status } = await client.runSimulation(
        {
          simulationId,
          decks: [
            { id: matchup.deckVersionAId, deck: dckA },
            { id: matchup.deckVersionBId, deck: dckB },
          ],
          games: batch.count,
          gameIndexOffset: batch.start,
          startingPlayer: cfg.startingPlayer,
          baseSeed: cfg.baseSeed !== undefined ? Number(cfg.baseSeed) : null,
          maxTurns: cfg.maxTurns ?? null,
          gameTimeoutMs: cfg.timeoutMs,
          aiProfiles: [cfg.aiProfileIds[0] || null, cfg.aiProfileIds[1] || null],
          cardTelemetry: true,
          recordGameIndices: recordedIndices(cfg.logging, batch.start, batch.count),
        },
        (r) => this.record(run, matchup, runId, r, commit),
      );
      healthy = status.workerHealthy;
      if (status.status === 'failed') error = 'engine reported the batch as failed';
    } catch (e) {
      error = (e as Error).message;
      healthy = false;
    }
    run.workers.set(index, { client, simulationId: null });

    const recorded = this.store.experiments.completedIndices(matchup.id);
    const missing: number[] = [];
    for (let i = batch.start; i < batch.start + batch.count; i++) {
      if (!recorded.has(i)) missing.push(i);
    }
    if (run.cancelled) {
      this.store.experiments.finishRun(runId, 'cancelled');
      return;
    }
    if (missing.length === 0) {
      this.store.experiments.finishRun(runId, 'completed');
    } else {
      const reason = error ?? `${missing.length} game(s) missing from the batch`;
      this.store.experiments.finishRun(runId, 'failed', reason);
      if (batch.attempt < maxAttempts) {
        run.queue.push(...batchesFromIndices(matchup, missing, batch.count, batch.attempt + 1));
        run.message = `Retrying ${missing.length} game(s) after: ${reason}`;
      } else {
        run.failures.push(`${missing.length} game(s) from index ${missing[0]} could not be run (${reason})`);
      }
    }
    if (!healthy) {
      // A stuck or crashed engine is replaced before the next batch.
      await this.workers.stopWorker(client).catch(() => {});
      client.kill();
    }
  }

  private record(run: ActiveRun, matchup: MatchupRow, runId: string, r: SimulationGameResult, commit: string): void {
    let inserted: boolean;
    try {
      inserted = this.store.experiments.insertResult(run.experimentId, matchup.id, runId, r, commit);
    } catch (e) {
      // Results that cannot be saved are not results: stop the run (resumable later) rather than
      // keep playing games that would be lost.
      this.abort(run, `Game results could not be saved (${(e as Error).message}). Recorded games are kept; resume once the problem is fixed.`);
      throw e;
    }
    if (!inserted) return;
    run.recordedGames++;
    run.sessionGames++;
    run.outcomes[r.outcome] = (run.outcomes[r.outcome] ?? 0) + 1;
    if (r.outcome === 'win' && r.winnerSeat === 0) run.winsA++;
    if (r.outcome === 'win' && r.winnerSeat === 1) run.winsB++;
    this.emitProgress(run, false);
  }

  private snapshot(run: ActiveRun, status: ExperimentStatus): ExperimentProgress {
    const elapsedMin = (Date.now() - run.sessionStart) / 60_000;
    const rate = run.sessionGames > 0 && elapsedMin > 0 ? run.sessionGames / elapsedMin : null;
    const remaining = Math.max(0, run.totalGames - run.recordedGames);
    return {
      experimentId: run.experimentId,
      status,
      totalGames: run.totalGames,
      recordedGames: run.recordedGames,
      outcomes: { ...run.outcomes },
      winsA: run.winsA,
      winsB: run.winsB,
      activeWorkers: run.workers.size,
      gamesPerMinute: rate === null ? null : Math.round(rate * 10) / 10,
      etaSeconds: rate === null || status !== 'running' ? null : Math.round((remaining / rate) * 60),
      message: run.message,
    };
  }

  private emitProgress(run: ActiveRun, force: boolean, status: ExperimentStatus = 'running'): void {
    const now = Date.now();
    if (!force && now - run.lastEmit < (this.options.progressIntervalMs ?? 250)) return;
    run.lastEmit = now;
    this.emit('progress', this.snapshot(run, status));
  }

  private abort(run: ActiveRun, reason: string): void {
    if (run.fatal) return;
    run.fatal = reason;
    run.cancelled = true;
    run.queue.length = 0;
    run.message = reason;
    for (const w of run.workers.values()) {
      if (w.simulationId) w.client.cancelSimulation(w.simulationId).catch(() => {});
    }
    this.emitProgress(run, true);
  }

  /** Stops an experiment; recorded games are kept and the rest can be resumed later. */
  cancel(experimentId: string, interrupted = false): void {
    const run = this.active.get(experimentId);
    if (!run) return;
    run.cancelled = true;
    run.interrupted = interrupted;
    run.queue.length = 0;
    run.message = interrupted ? 'Interrupted' : 'Cancelling…';
    for (const w of run.workers.values()) {
      if (w.simulationId) w.client.cancelSimulation(w.simulationId).catch(() => {});
    }
    this.emitProgress(run, true);
  }

  /** On quit: interrupt everything (resumable) and wait for workers to stop. */
  async shutdown(): Promise<void> {
    const pending = [...this.active.values()];
    for (const run of pending) this.cancel(run.experimentId, true);
    await Promise.allSettled(pending.map((r) => r.done));
  }
}

/**
 * Which games keep a full log (events and step snapshots) for replay (spec 9.5): every game,
 * every tenth game ("sampled"), or none ("summary").
 */
export function recordedIndices(logging: 'summary' | 'sampled' | 'full', start: number, count: number): number[] {
  if (logging === 'summary') return [];
  const out: number[] = [];
  for (let i = start; i < start + count; i++) if (logging === 'full' || i % 10 === 0) out.push(i);
  return out;
}
