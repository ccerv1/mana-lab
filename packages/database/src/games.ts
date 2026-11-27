import { gunzipSync, gzipSync } from 'node:zlib';
import type { GameCompleted, GameEvent, GameLog } from '@mana-lab/domain';
import { nowIso, type Database } from './db.js';

export type GameMode = 'human_vs_ai' | 'ai_vs_ai' | 'hotseat';
export type PlayedGameStatus = 'running' | 'completed' | 'cancelled' | 'error' | 'interrupted';

export interface NewGame {
  id: string;
  mode: GameMode;
  engineVersion: string;
  engineCommit: string;
  seed: string | null;
  perspective: string;
  players: Array<{
    seat: 0 | 1;
    name: string;
    controller: 'human' | 'ai';
    aiProfile: string | null;
    deckVersionId: string;
    forgePlayerId: string | null;
  }>;
}

export interface PlayedGameRow {
  id: string;
  mode: GameMode;
  engineVersion: string;
  engineCommit: string;
  seed: string | null;
  status: PlayedGameStatus;
  outcome: 'win' | 'draw' | 'cancelled' | 'error' | null;
  winnerSeat: number | null;
  outcomeReason: string | null;
  error: string | null;
  totalTurns: number | null;
  durationMs: number | null;
  perspective: string;
  startedAt: string;
  completedAt: string | null;
  players: Array<{
    seat: number;
    name: string;
    controller: 'human' | 'ai';
    aiProfile: string | null;
    deckVersionId: string;
    deckId: string;
    deckName: string;
    versionNumber: number;
    forgePlayerId: string | null;
    finalLife: number | null;
    mulligans: number | null;
    lossReason: string | null;
  }>;
  eventCount: number;
  snapshotCount: number;
}

interface GameDb {
  id: string;
  mode: GameMode;
  engine_version: string;
  engine_commit: string;
  seed: string | null;
  status: PlayedGameStatus;
  outcome: PlayedGameRow['outcome'];
  winner_seat: number | null;
  outcome_reason: string | null;
  error: string | null;
  total_turns: number | null;
  duration_ms: number | null;
  perspective: string;
  started_at: string;
  completed_at: string | null;
  event_count: number;
  snapshot_count: number;
}

/**
 * Games played in the app (human vs AI, hot-seat, watched AI games): which exact deck versions
 * met, the Forge commit, the outcome as Forge reported it, and the full event log (spec 9.5).
 */
export class GameRepository {
  constructor(private readonly db: Database) {}

  create(g: NewGame): void {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO games (id, mode, engine_version, engine_commit, ruleset, seed, status, perspective, started_at)
         VALUES ($id, $mode, $ver, $commit, 'constructed', $seed, 'running', $perspective, $now)`,
        { id: g.id, mode: g.mode, ver: g.engineVersion, commit: g.engineCommit, seed: g.seed, perspective: g.perspective, now: nowIso() },
      );
      for (const p of g.players) {
        this.db.run(
          `INSERT INTO game_players (game_id, seat, name, controller, ai_profile, deck_version_id, forge_player_id)
           VALUES ($game, $seat, $name, $controller, $ai, $version, $pid)`,
          { game: g.id, seat: p.seat, name: p.name, controller: p.controller, ai: p.aiProfile, version: p.deckVersionId, pid: p.forgePlayerId },
        );
      }
    });
  }

  /** Appends events (idempotent on sequence numbers). */
  appendEvents(gameId: string, events: readonly GameEvent[]): void {
    if (events.length === 0) return;
    this.db.transaction(() => {
      for (const e of events) {
        this.db.run(
          'INSERT OR IGNORE INTO game_events (game_id, sequence, turn, type, event_json) VALUES ($g, $seq, $turn, $type, $json)',
          { g: gameId, seq: e.sequence, turn: e.turn, type: e.type, json: JSON.stringify(e) },
        );
      }
    });
  }

  /** Records the outcome Forge reported. A cancelled or failed game is never recorded as a loss. */
  complete(gameId: string, c: GameCompleted): void {
    const status: PlayedGameStatus = c.outcome === 'cancelled' ? 'cancelled' : c.outcome === 'error' ? 'error' : 'completed';
    this.db.transaction(() => {
      this.db.run(
        `UPDATE games SET status = $status, outcome = $outcome, winner_seat = $winner, outcome_reason = $reason, error = $error,
                total_turns = $turns, duration_ms = $ms, completed_at = $now WHERE id = $id`,
        {
          id: gameId,
          status,
          outcome: c.outcome,
          winner: c.outcome === 'win' ? c.winnerSeat : null,
          reason: c.reason,
          error: c.error,
          turns: c.turns,
          ms: Math.round(c.durationMs),
          now: nowIso(),
        },
      );
      for (const p of c.players) {
        this.db.run('UPDATE game_players SET final_life = $life, mulligans = $mull, loss_reason = $loss WHERE game_id = $g AND seat = $seat', {
          g: gameId,
          seat: p.seat,
          life: p.life,
          mull: p.mulligans,
          loss: p.lossReason,
        });
      }
    });
  }

  /** Marks a game that stopped without a Forge result (engine crash, app quit). */
  fail(gameId: string, status: 'error' | 'interrupted', error: string): void {
    this.db.run(
      `UPDATE games SET status = $status, outcome = CASE WHEN $status = 'error' THEN 'error' ELSE NULL END, error = $error, completed_at = $now
        WHERE id = $id AND status = 'running'`,
      { id: gameId, status, error, now: nowIso() },
    );
  }

  /** Games left "running" by a previous session (the app quit or crashed mid-game). */
  interruptStale(): number {
    return this.db.run(`UPDATE games SET status = 'interrupted', completed_at = $now WHERE status = 'running'`, { now: nowIso() }).changes;
  }

  get(gameId: string): PlayedGameRow | undefined {
    const r = this.db.get<GameDb>(`SELECT g.*, (SELECT COUNT(*) FROM game_events e WHERE e.game_id = g.id) AS event_count FROM games g WHERE g.id = $id`, {
      id: gameId,
    });
    return r ? this.toRow(r) : undefined;
  }

  list(limit = 50): PlayedGameRow[] {
    return this.db
      .all<GameDb>(
        `SELECT g.*, (SELECT COUNT(*) FROM game_events e WHERE e.game_id = g.id) AS event_count FROM games g ORDER BY g.started_at DESC LIMIT $limit`,
        { limit },
      )
      .map((r) => this.toRow(r));
  }

  /** Board snapshots for replays (as the recorded perspective saw them), gzip-compressed. */
  saveSnapshots(gameId: string, snapshots: GameLog['snapshots']): void {
    this.db.run('UPDATE games SET snapshots_gz = $gz, snapshot_count = $n WHERE id = $id', {
      id: gameId,
      gz: gzipSync(JSON.stringify(snapshots)),
      n: snapshots.length,
    });
  }

  /** Events and snapshots of a played game, for the replay viewer. */
  log(gameId: string): GameLog | null {
    const r = this.db.get<{ snapshots_gz: Uint8Array | null }>('SELECT snapshots_gz FROM games WHERE id = $id', { id: gameId });
    if (!r) return null;
    return {
      events: this.events(gameId),
      snapshots: r.snapshots_gz ? (JSON.parse(gunzipSync(r.snapshots_gz).toString('utf8')) as GameLog['snapshots']) : [],
      truncated: false,
    };
  }

  events(gameId: string): GameEvent[] {
    return this.db
      .all<{ event_json: string }>('SELECT event_json FROM game_events WHERE game_id = $g ORDER BY sequence', { g: gameId })
      .map((r) => JSON.parse(r.event_json) as GameEvent);
  }

  private toRow(r: GameDb): PlayedGameRow {
    const players = this.db.all<{
      seat: number;
      name: string;
      controller: 'human' | 'ai';
      ai_profile: string | null;
      deck_version_id: string;
      deck_id: string;
      deck_name: string;
      version_number: number;
      forge_player_id: string | null;
      final_life: number | null;
      mulligans: number | null;
      loss_reason: string | null;
    }>(
      `SELECT p.seat, p.name, p.controller, p.ai_profile, p.deck_version_id, v.deck_id, d.name AS deck_name, v.version_number,
              p.forge_player_id, p.final_life, p.mulligans, p.loss_reason
         FROM game_players p JOIN deck_versions v ON v.id = p.deck_version_id JOIN decks d ON d.id = v.deck_id
        WHERE p.game_id = $g ORDER BY p.seat`,
      { g: r.id },
    );
    return {
      id: r.id,
      mode: r.mode,
      engineVersion: r.engine_version,
      engineCommit: r.engine_commit,
      seed: r.seed,
      status: r.status,
      outcome: r.outcome,
      winnerSeat: r.winner_seat,
      outcomeReason: r.outcome_reason,
      error: r.error,
      totalTurns: r.total_turns,
      durationMs: r.duration_ms,
      perspective: r.perspective,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      eventCount: r.event_count,
      snapshotCount: r.snapshot_count ?? 0,
      players: players.map((p) => ({
        seat: p.seat,
        name: p.name,
        controller: p.controller,
        aiProfile: p.ai_profile,
        deckVersionId: p.deck_version_id,
        deckId: p.deck_id,
        deckName: p.deck_name,
        versionNumber: p.version_number,
        forgePlayerId: p.forge_player_id,
        finalLife: p.final_life,
        mulligans: p.mulligans,
        lossReason: p.loss_reason,
      })),
    };
  }
}
