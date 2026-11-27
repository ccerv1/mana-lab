import { randomUUID } from 'node:crypto';
import {
  OptimizationConfigSchema,
  OptimizationStateSchema,
  type OptimizationConfig,
  type OptimizationState,
} from '@mana-lab/domain';
import { nowIso, type Database } from './db.js';
import type { ExperimentStatus } from './experiments.js';

export type OptimizationStatus = ExperimentStatus;

export interface OptimizationRow {
  id: string;
  name: string;
  deckId: string;
  baselineVersionId: string;
  candidateDeckId: string | null;
  config: OptimizationConfig;
  state: OptimizationState;
  status: OptimizationStatus;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

interface OptimizationDb {
  id: string;
  name: string;
  deck_id: string;
  baseline_version_id: string;
  candidate_deck_id: string | null;
  config_json: string;
  state_json: string;
  status: OptimizationStatus;
  error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

const toRow = (r: OptimizationDb): OptimizationRow => ({
  id: r.id,
  name: r.name,
  deckId: r.deck_id,
  baselineVersionId: r.baseline_version_id,
  candidateDeckId: r.candidate_deck_id,
  config: OptimizationConfigSchema.parse(JSON.parse(r.config_json)),
  state: OptimizationStateSchema.parse(JSON.parse(r.state_json)),
  status: r.status,
  error: r.error,
  createdAt: r.created_at,
  startedAt: r.started_at,
  completedAt: r.completed_at,
});

/** Deck optimization runs (spec 13). Their games are stored as ordinary experiments. */
export class OptimizationRepository {
  constructor(private readonly db: Database) {}

  create(deckId: string, config: OptimizationConfig, state: OptimizationState): OptimizationRow {
    const id = randomUUID();
    const c = OptimizationConfigSchema.parse(config);
    this.db.run(
      `INSERT INTO optimizations (id, name, deck_id, baseline_version_id, config_json, state_json, status, created_at)
       VALUES ($id, $name, $deckId, $baseline, $config, $state, 'pending', $now)`,
      { id, name: c.name, deckId, baseline: c.baselineVersionId, config: JSON.stringify(c), state: JSON.stringify(OptimizationStateSchema.parse(state)), now: nowIso() },
    );
    return this.get(id)!;
  }

  get(id: string): OptimizationRow | undefined {
    const r = this.db.get<OptimizationDb>('SELECT * FROM optimizations WHERE id = $id', { id });
    return r ? toRow(r) : undefined;
  }

  list(): OptimizationRow[] {
    return this.db.all<OptimizationDb>('SELECT * FROM optimizations ORDER BY created_at DESC').map(toRow);
  }

  setState(id: string, state: OptimizationState): void {
    this.db.run('UPDATE optimizations SET state_json = $state WHERE id = $id', { id, state: JSON.stringify(OptimizationStateSchema.parse(state)) });
  }

  setCandidateDeck(id: string, deckId: string): void {
    this.db.run('UPDATE optimizations SET candidate_deck_id = $deckId WHERE id = $id', { id, deckId });
  }

  setStatus(id: string, status: OptimizationStatus, fields: { error?: string | null; started?: boolean; completed?: boolean } = {}): void {
    this.db.run(
      `UPDATE optimizations SET status = $status,
              error = CASE WHEN $hasError = 1 THEN $error ELSE error END,
              started_at = CASE WHEN $started = 1 AND started_at IS NULL THEN $now ELSE started_at END,
              completed_at = CASE WHEN $completed = 1 THEN $now WHEN $status = 'running' THEN NULL ELSE completed_at END
        WHERE id = $id`,
      {
        id,
        status,
        hasError: fields.error !== undefined,
        error: fields.error ?? null,
        started: fields.started ?? false,
        completed: fields.completed ?? false,
        now: nowIso(),
      },
    );
  }

  /** On startup: runs left "running" by a crash or quit become "interrupted" (resumable). */
  markInterrupted(): string[] {
    const ids = this.db.all<{ id: string }>("SELECT id FROM optimizations WHERE status = 'running'").map((r) => r.id);
    this.db.run("UPDATE optimizations SET status = 'interrupted' WHERE status = 'running'");
    return ids;
  }

  /** Experiments (baseline, stages, validation) that belong to a run. */
  experimentIds(id: string): string[] {
    return this.db.all<{ id: string }>('SELECT id FROM experiments WHERE optimization_id = $id ORDER BY created_at', { id }).map((r) => r.id);
  }
}
