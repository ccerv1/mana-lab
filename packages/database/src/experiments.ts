import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import {
  ExperimentConfigSchema,
  SimulationGameResultSchema,
  type ExperimentConfig,
  type GameLog,
  type SimulationGameResult,
  type SimulationOutcome,
} from '@mana-lab/domain';
import { nowIso, type Database } from './db.js';
import { CARD_TOTALS_REBUILD_SQL } from './migrations.js';

export type ExperimentStatus = 'pending' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';

export interface ExperimentRow {
  id: string;
  name: string;
  mode: ExperimentConfig['mode'];
  config: ExperimentConfig;
  status: ExperimentStatus;
  engineVersion: string | null;
  engineCommit: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  /** Set when the experiment is a phase of a deck optimization. */
  optimizationId: string | null;
}

export interface MatchupRow {
  id: string;
  experimentId: string;
  position: number;
  deckVersionAId: string;
  deckVersionBId: string;
  gamesRequested: number;
}

export interface ExperimentListRow extends ExperimentRow {
  gamesRequested: number;
  gamesRecorded: number;
  outcomes: Partial<Record<SimulationOutcome, number>>;
  winsA: number;
  winsB: number;
}

export interface ResultRow {
  resultId: string;
  gameIndex: number;
  matchupId: string;
  seed: string | null;
  outcome: SimulationOutcome;
  winnerSeat: number | null;
  startingSeat: number;
  turns: number;
  durationMs: number;
  winCondition: string | null;
  error: string | null;
  aFinalLife: number | null;
  bFinalLife: number | null;
  aMulligans: number | null;
  bMulligans: number | null;
  engineCommit: string;
  /** 1 when the full log (events and snapshots) was recorded for this game. */
  hasLog: number;
}

interface ExperimentDb {
  id: string;
  name: string;
  mode: ExperimentConfig['mode'];
  config_json: string;
  status: ExperimentStatus;
  engine_version: string | null;
  engine_commit: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  optimization_id: string | null;
}

const toExperiment = (r: ExperimentDb): ExperimentRow => ({
  id: r.id,
  name: r.name,
  mode: r.mode,
  config: ExperimentConfigSchema.parse(JSON.parse(r.config_json)),
  status: r.status,
  engineVersion: r.engine_version,
  engineCommit: r.engine_commit,
  error: r.error,
  createdAt: r.created_at,
  startedAt: r.started_at,
  completedAt: r.completed_at,
  optimizationId: r.optimization_id ?? null,
});

const CARD_TOTALS_UPSERT = `INSERT INTO card_matchup_totals (matchup_id, seat, card_name, drawn_games, drawn_wins, open_games, cast_games, cast_wins, copies_drawn, copies_cast, spells, resolved, cast_turn_sum, extended, extended_drawn, dmg_players, dmg_creatures, unused)
  VALUES ($m, $seat, $card, $drawn_games, $drawn_wins, $open_games, $cast_games, $cast_wins, $copies_drawn, $copies_cast, $spells, $resolved, $cast_turn_sum, $extended, $extended_drawn, $dmg_players, $dmg_creatures, $unused)
  ON CONFLICT(matchup_id, seat, card_name) DO UPDATE SET drawn_games = drawn_games + excluded.drawn_games, drawn_wins = drawn_wins + excluded.drawn_wins, open_games = open_games + excluded.open_games, cast_games = cast_games + excluded.cast_games, cast_wins = cast_wins + excluded.cast_wins, copies_drawn = copies_drawn + excluded.copies_drawn, copies_cast = copies_cast + excluded.copies_cast, spells = spells + excluded.spells, resolved = resolved + excluded.resolved, cast_turn_sum = cast_turn_sum + excluded.cast_turn_sum, extended = extended + excluded.extended, extended_drawn = extended_drawn + excluded.extended_drawn, dmg_players = dmg_players + excluded.dmg_players, dmg_creatures = dmg_creatures + excluded.dmg_creatures, unused = unused + excluded.unused`;

/** Per-card counts of one seat's decisive games (shape of @mana-lab/analytics' CardAggregates). */
export interface MatchupCardCounts {
  games: number;
  wins: number;
  cards: Map<
    string,
    {
      drawnGames: number;
      drawnWins: number;
      openGames: number;
      castGames: number;
      castWins: number;
      copiesDrawn: number;
      copiesCast: number;
      spells: number;
      resolved: number;
      castTurnSum: number;
      extended: number;
      extendedDrawn: number;
      dmgPlayers: number;
      dmgCreatures: number;
      unused: number;
    }
  >;
}

/** Wins per matchup (seat 0 always plays deck A). */
export interface MatchupRecord {
  matchupId: string;
  deckVersionAId: string;
  deckVersionBId: string;
  gamesRequested: number;
  games: number;
  decisive: number;
  winsA: number;
  winsB: number;
}

export class ExperimentRepository {
  constructor(private readonly db: Database) {}

  create(
    config: Omit<ExperimentConfig, 'id'> & { id?: string },
    matchups: Array<{ deckVersionAId: string; deckVersionBId: string; games: number }>,
    opts: { optimizationId?: string } = {},
  ): ExperimentRow {
    const id = config.id ?? randomUUID();
    const full = ExperimentConfigSchema.parse({ ...config, id });
    if (matchups.length === 0) throw new Error('an experiment needs at least one matchup');
    return this.db.transaction(() => {
      this.db.run(
        `INSERT INTO experiments (id, name, mode, config_json, status, optimization_id, created_at)
         VALUES ($id, $name, $mode, $config, 'pending', $optimizationId, $now)`,
        { id, name: full.name, mode: full.mode, config: JSON.stringify(full), optimizationId: opts.optimizationId ?? null, now: nowIso() },
      );
      matchups.forEach((m, position) => {
        this.db.run(
          `INSERT INTO experiment_matchups (id, experiment_id, position, deck_version_a_id, deck_version_b_id, games_requested)
           VALUES ($id, $experimentId, $position, $a, $b, $games)`,
          { id: randomUUID(), experimentId: id, position, a: m.deckVersionAId, b: m.deckVersionBId, games: m.games },
        );
      });
      return this.get(id)!;
    });
  }

  get(id: string): ExperimentRow | undefined {
    const r = this.db.get<ExperimentDb>('SELECT * FROM experiments WHERE id = $id', { id });
    return r ? toExperiment(r) : undefined;
  }

  /** The user's experiments; an optimization's phases are listed with the optimization instead. */
  list(): ExperimentListRow[] {
    const rows = this.db.all<ExperimentDb>('SELECT * FROM experiments WHERE optimization_id IS NULL ORDER BY created_at DESC');
    return rows.map((r) => ({ ...toExperiment(r), ...this.counts(r.id) }));
  }

  counts(experimentId: string): Pick<ExperimentListRow, 'gamesRequested' | 'gamesRecorded' | 'outcomes' | 'winsA' | 'winsB'> {
    const requested =
      this.db.get<{ n: number | null }>('SELECT SUM(games_requested) AS n FROM experiment_matchups WHERE experiment_id = $id', { id: experimentId })?.n ?? 0;
    const outcomes: Partial<Record<SimulationOutcome, number>> = {};
    let recorded = 0;
    for (const o of this.db.all<{ outcome: SimulationOutcome; n: number }>(
      'SELECT outcome, COUNT(*) AS n FROM simulation_results WHERE experiment_id = $id GROUP BY outcome',
      { id: experimentId },
    )) {
      outcomes[o.outcome] = o.n;
      recorded += o.n;
    }
    const wins = this.db.all<{ seat: number; n: number }>(
      `SELECT winner_seat AS seat, COUNT(*) AS n FROM simulation_results
        WHERE experiment_id = $id AND outcome = 'win' GROUP BY winner_seat`,
      { id: experimentId },
    );
    return {
      gamesRequested: requested,
      gamesRecorded: recorded,
      outcomes,
      winsA: wins.find((w) => w.seat === 0)?.n ?? 0,
      winsB: wins.find((w) => w.seat === 1)?.n ?? 0,
    };
  }

  /** Decisive games and wins per matchup, straight from the stored results. */
  matchupRecords(experimentId: string): MatchupRecord[] {
    return this.db.all<MatchupRecord>(
      `SELECT m.id AS matchupId, m.deck_version_a_id AS deckVersionAId, m.deck_version_b_id AS deckVersionBId,
              m.games_requested AS gamesRequested,
              COUNT(r.id) AS games,
              COALESCE(SUM(CASE WHEN r.outcome = 'win' AND r.winner_seat IN (0, 1) THEN 1 ELSE 0 END), 0) AS decisive,
              COALESCE(SUM(CASE WHEN r.outcome = 'win' AND r.winner_seat = 0 THEN 1 ELSE 0 END), 0) AS winsA,
              COALESCE(SUM(CASE WHEN r.outcome = 'win' AND r.winner_seat = 1 THEN 1 ELSE 0 END), 0) AS winsB
         FROM experiment_matchups m LEFT JOIN simulation_results r ON r.matchup_id = m.id
        WHERE m.experiment_id = $experimentId
        GROUP BY m.id ORDER BY m.position`,
      { experimentId },
    );
  }

  matchups(experimentId: string): MatchupRow[] {
    return this.db.all<MatchupRow>(
      `SELECT id, experiment_id AS experimentId, position, deck_version_a_id AS deckVersionAId,
              deck_version_b_id AS deckVersionBId, games_requested AS gamesRequested
         FROM experiment_matchups WHERE experiment_id = $experimentId ORDER BY position`,
      { experimentId },
    );
  }

  setStatus(
    id: string,
    status: ExperimentStatus,
    fields: { engineVersion?: string; engineCommit?: string; error?: string | null; started?: boolean; completed?: boolean } = {},
  ): void {
    this.db.run(
      `UPDATE experiments SET status = $status,
              engine_version = COALESCE($engineVersion, engine_version),
              engine_commit = COALESCE($engineCommit, engine_commit),
              error = CASE WHEN $hasError = 1 THEN $error ELSE error END,
              started_at = CASE WHEN $started = 1 THEN $now ELSE started_at END,
              completed_at = CASE WHEN $completed = 1 THEN $now WHEN $status = 'running' THEN NULL ELSE completed_at END
        WHERE id = $id`,
      {
        id,
        status,
        engineVersion: fields.engineVersion ?? null,
        engineCommit: fields.engineCommit ?? null,
        hasError: fields.error !== undefined,
        error: fields.error ?? null,
        started: fields.started ?? false,
        completed: fields.completed ?? false,
        now: nowIso(),
      },
    );
  }

  /** On startup: experiments left "running" by a crash or quit become "interrupted" (resumable). */
  markInterrupted(): string[] {
    const ids = this.db.all<{ id: string }>("SELECT id FROM experiments WHERE status IN ('running', 'pending') AND started_at IS NOT NULL").map((r) => r.id);
    this.db.run("UPDATE experiments SET status = 'interrupted' WHERE status IN ('running', 'pending') AND started_at IS NOT NULL");
    this.db.run("UPDATE simulation_runs SET status = 'failed', error = 'interrupted', completed_at = $now WHERE status = 'running'", { now: nowIso() });
    return ids;
  }

  createRun(run: { experimentId: string; matchupId: string; workerIndex: number; start: number; count: number; attempt: number; engineCommit: string | null }): string {
    const id = randomUUID();
    this.db.run(
      `INSERT INTO simulation_runs (id, experiment_id, matchup_id, worker_index, game_index_start, game_count, attempt, status, engine_commit, started_at)
       VALUES ($id, $experimentId, $matchupId, $workerIndex, $start, $count, $attempt, 'running', $engineCommit, $now)`,
      { id, ...run, now: nowIso() },
    );
    return id;
  }

  finishRun(runId: string, status: 'completed' | 'failed' | 'cancelled', error?: string): void {
    this.db.run('UPDATE simulation_runs SET status = $status, error = $error, completed_at = $now WHERE id = $id', {
      id: runId,
      status,
      error: error ?? null,
      now: nowIso(),
    });
  }

  /**
   * Persists one game atomically. Cancelled games are not stored (they are re-run on resume).
   * Returns false when the game index was already recorded (e.g. a retried batch).
   */
  insertResult(experimentId: string, matchupId: string, runId: string | null, result: SimulationGameResult, engineCommit: string): boolean {
    if (result.outcome === 'cancelled') return false;
    const a = result.players.find((p) => p.seat === 0);
    const b = result.players.find((p) => p.seat === 1);
    return this.db.transaction(() => {
      const id = randomUUID();
      const r = this.db.run(
        `INSERT OR IGNORE INTO simulation_results
           (id, experiment_id, matchup_id, run_id, game_index, seed, outcome, winner_seat, starting_seat, turns, duration_ms,
            win_condition, error, a_final_life, b_final_life, a_mulligans, b_mulligans, engine_commit, raw_json, created_at)
         VALUES ($id, $experimentId, $matchupId, $runId, $gameIndex, $seed, $outcome, $winnerSeat, $startingSeat, $turns, $durationMs,
            $winCondition, $error, $aLife, $bLife, $aMull, $bMull, $engineCommit, $raw, $now)`,
        {
          id,
          experimentId,
          matchupId,
          runId,
          gameIndex: result.gameIndex,
          seed: result.seed,
          outcome: result.outcome,
          winnerSeat: result.winnerSeat,
          startingSeat: result.startingSeat,
          turns: result.turns,
          durationMs: Math.round(result.durationMs),
          winCondition: result.winCondition,
          error: result.error,
          aLife: a?.finalLife ?? null,
          bLife: b?.finalLife ?? null,
          aMull: a?.mulligans ?? null,
          bMull: b?.mulligans ?? null,
          engineCommit,
          raw: JSON.stringify({ ...result, log: undefined }),
          now: nowIso(),
        },
      );
      if (r.changes === 0) return false;
      if (result.log) {
        this.db.run(
          `INSERT INTO simulation_logs (result_id, events_gz, snapshots_gz, event_count, snapshot_count, truncated)
           VALUES ($id, $events, $snapshots, $ne, $ns, $truncated)`,
          {
            id,
            events: gzipSync(JSON.stringify(result.log.events)),
            snapshots: gzipSync(JSON.stringify(result.log.snapshots)),
            ne: result.log.events.length,
            ns: result.log.snapshots.length,
            truncated: result.log.truncated ? 1 : 0,
          },
        );
      }
      for (const p of result.players) {
        for (const [card, s] of Object.entries(p.cards ?? {})) {
          this.db.run(
            `INSERT INTO card_game_stats (result_id, seat, card_name, drawn, opening_hand, cast, lands_played,
                                          resolved, cast_turn_sum, damage_to_players, damage_to_creatures, unused_at_end)
             VALUES ($id, $seat, $card, $drawn, $opening, $cast, $lands, $resolved, $turns, $dmgP, $dmgC, $unused)`,
            {
              id,
              seat: p.seat,
              card,
              drawn: s.drawn,
              opening: s.openingHand,
              cast: s.cast,
              lands: s.landsPlayed,
              resolved: s.resolved ?? null,
              turns: s.castTurnSum ?? null,
              dmgP: s.damageToPlayers ?? null,
              dmgC: s.damageToCreatures ?? null,
              unused: s.unusedAtEnd ?? null,
            },
          );
        }
      }
      this.addCardTotals(matchupId, result);
      return true;
    });
  }

  /** Running per-card totals for one newly stored decisive game (same rules as cardAggregates). */
  private addCardTotals(matchupId: string, result: SimulationGameResult): void {
    if (result.outcome !== 'win' || (result.winnerSeat !== 0 && result.winnerSeat !== 1)) return;
    for (const p of result.players) {
      const cards = Object.entries(p.cards ?? {});
      if (cards.length === 0) continue;
      const won = result.winnerSeat === p.seat ? 1 : 0;
      this.db.run(
        `INSERT INTO seat_matchup_totals (matchup_id, seat, games, wins) VALUES ($m, $seat, 1, $won)
         ON CONFLICT(matchup_id, seat) DO UPDATE SET games = games + 1, wins = wins + excluded.wins`,
        { m: matchupId, seat: p.seat, won },
      );
      for (const [card, s] of cards) {
        const used = s.cast + s.landsPlayed;
        const ext = s.resolved !== undefined;
        const v: Record<string, number> = {
          drawn_games: s.drawn > 0 ? 1 : 0,
          drawn_wins: s.drawn > 0 ? won : 0,
          open_games: s.openingHand > 0 ? 1 : 0,
          cast_games: used > 0 ? 1 : 0,
          cast_wins: used > 0 ? won : 0,
          copies_drawn: s.drawn,
          copies_cast: used,
          spells: ext ? s.cast : 0,
          resolved: s.resolved ?? 0,
          cast_turn_sum: ext ? (s.castTurnSum ?? 0) : 0,
          extended: ext ? 1 : 0,
          extended_drawn: ext && s.drawn > 0 ? 1 : 0,
          dmg_players: ext ? (s.damageToPlayers ?? 0) : 0,
          dmg_creatures: ext ? (s.damageToCreatures ?? 0) : 0,
          unused: ext ? (s.unusedAtEnd ?? 0) : 0,
        };
        this.db.run(CARD_TOTALS_UPSERT, { m: matchupId, seat: p.seat, card, ...v });
      }
    }
  }

  /** Recomputes every running total from card_game_stats (repair; migration 7 does the same). */
  rebuildCardTotals(): void {
    this.db.transaction(() => this.db.raw.exec(CARD_TOTALS_REBUILD_SQL));
  }

  /**
   * Game-by-game agreement between an experiment and its re-run (same deck versions, same seeds):
   * games are paired by matchup position and game index.
   */
  compareRuns(originalId: string, rerunId: string): { compared: number; sameOutcome: number; sameWinner: number; identical: number } {
    const r = this.db.get<{ n: number; o: number | null; w: number | null; i: number | null }>(
      `SELECT COUNT(*) AS n,
              SUM(a.outcome = b.outcome) AS o,
              SUM(a.outcome = b.outcome AND COALESCE(a.winner_seat, -1) = COALESCE(b.winner_seat, -1)) AS w,
              SUM(a.outcome = b.outcome AND COALESCE(a.winner_seat, -1) = COALESCE(b.winner_seat, -1) AND a.turns = b.turns) AS i
         FROM simulation_results a
         JOIN experiment_matchups ma ON ma.id = a.matchup_id
         JOIN experiment_matchups mb ON mb.experiment_id = $rerun AND mb.position = ma.position
         JOIN simulation_results b ON b.matchup_id = mb.id AND b.game_index = a.game_index
        WHERE a.experiment_id = $original`,
      { original: originalId, rerun: rerunId },
    );
    return { compared: r?.n ?? 0, sameOutcome: r?.o ?? 0, sameWinner: r?.w ?? 0, identical: r?.i ?? 0 };
  }

  completedIndices(matchupId: string): Set<number> {
    return new Set(
      this.db.all<{ i: number }>('SELECT game_index AS i FROM simulation_results WHERE matchup_id = $matchupId', { matchupId }).map((r) => r.i),
    );
  }

  /** Full engine results (validated) for analysis. */
  results(filter: { experimentId?: string; matchupId?: string }): SimulationGameResult[] {
    const rows = this.db.all<{ raw_json: string }>(
      `SELECT raw_json FROM simulation_results
        WHERE ($experimentId IS NULL OR experiment_id = $experimentId) AND ($matchupId IS NULL OR matchup_id = $matchupId)
        ORDER BY matchup_id, game_index`,
      { experimentId: filter.experimentId ?? null, matchupId: filter.matchupId ?? null },
    );
    return rows.map((r) => SimulationGameResultSchema.parse(JSON.parse(r.raw_json)));
  }

  /**
   * Results for the matchup summary read from columns only (no JSON): outcome, seats, turns,
   * duration, final life and mulligans. Seat 0 always plays deck A. Fast for large experiments.
   */
  summaryResults(matchupId: string): SimulationGameResult[] {
    const m = this.db.get<{ a: string; b: string }>('SELECT deck_version_a_id AS a, deck_version_b_id AS b FROM experiment_matchups WHERE id = $id', { id: matchupId });
    if (!m) return [];
    const rows = this.db.all<{
      game_index: number; outcome: SimulationOutcome; winner_seat: number | null; starting_seat: number; turns: number; duration_ms: number;
      a_final_life: number | null; b_final_life: number | null; a_mulligans: number | null; b_mulligans: number | null;
    }>(
      `SELECT game_index, outcome, winner_seat, starting_seat, turns, duration_ms, a_final_life, b_final_life, a_mulligans, b_mulligans
         FROM simulation_results WHERE matchup_id = $id ORDER BY game_index`,
      { id: matchupId },
    );
    return rows.map((r) => ({
      simulationId: '',
      gameIndex: r.game_index,
      seed: null,
      outcome: r.outcome,
      winnerSeat: r.winner_seat,
      winnerDeckId: r.winner_seat === 0 ? m.a : r.winner_seat === 1 ? m.b : null,
      startingSeat: r.starting_seat,
      turns: r.turns,
      durationMs: r.duration_ms,
      winCondition: null,
      error: null,
      players: [
        { seat: 0, deckId: m.a, finalLife: r.a_final_life, poison: null, mulligans: r.a_mulligans ?? 0, lossReason: null },
        { seat: 1, deckId: m.b, finalLife: r.b_final_life, poison: null, mulligans: r.b_mulligans ?? 0, lossReason: null },
      ],
    }));
  }

  /**
   * Per-card counts over one seat's decisive games: the running totals kept with every stored game,
   * equal to what @mana-lab/analytics' cardAggregates computes from whole results (tested).
   */
  cardCounts(matchupId: string, seat: 0 | 1): MatchupCardCounts {
    const totals = this.db.get<{ games: number; wins: number }>('SELECT games, wins FROM seat_matchup_totals WHERE matchup_id = $m AND seat = $seat', { m: matchupId, seat });
    const rows = this.db.all<Record<string, number> & { card_name: string }>('SELECT * FROM card_matchup_totals WHERE matchup_id = $m AND seat = $seat', { m: matchupId, seat });
    const cards: MatchupCardCounts['cards'] = new Map();
    for (const r of rows) {
      cards.set(r.card_name, {
        drawnGames: r.drawn_games!,
        drawnWins: r.drawn_wins!,
        openGames: r.open_games!,
        castGames: r.cast_games!,
        castWins: r.cast_wins!,
        copiesDrawn: r.copies_drawn!,
        copiesCast: r.copies_cast!,
        spells: r.spells!,
        resolved: r.resolved!,
        castTurnSum: r.cast_turn_sum!,
        extended: r.extended!,
        extendedDrawn: r.extended_drawn!,
        dmgPlayers: r.dmg_players!,
        dmgCreatures: r.dmg_creatures!,
        unused: r.unused!,
      });
    }
    return { games: totals?.games ?? 0, wins: totals?.wins ?? 0, cards };
  }

  /** The recorded log of one simulation game, if it was recorded. */
  simulationLog(resultId: string): GameLog | null {
    const r = this.db.get<{ events_gz: Uint8Array; snapshots_gz: Uint8Array; truncated: number }>(
      'SELECT events_gz, snapshots_gz, truncated FROM simulation_logs WHERE result_id = $id',
      { id: resultId },
    );
    if (!r) return null;
    return {
      events: JSON.parse(gunzipSync(r.events_gz).toString('utf8')) as GameLog['events'],
      snapshots: JSON.parse(gunzipSync(r.snapshots_gz).toString('utf8')) as GameLog['snapshots'],
      truncated: r.truncated === 1,
    };
  }

  /** The stored result (with deck and experiment context) for a recorded game. */
  resultById(resultId: string): { result: SimulationGameResult; experimentId: string; matchupId: string; deckVersionIds: [string, string]; engineCommit: string } | null {
    const r = this.db.get<{ raw_json: string; experiment_id: string; matchup_id: string; a: string; b: string; engine_commit: string }>(
      `SELECT r.raw_json, r.experiment_id, r.matchup_id, m.deck_version_a_id AS a, m.deck_version_b_id AS b, r.engine_commit
         FROM simulation_results r JOIN experiment_matchups m ON m.id = r.matchup_id WHERE r.id = $id`,
      { id: resultId },
    );
    if (!r) return null;
    return {
      result: SimulationGameResultSchema.parse(JSON.parse(r.raw_json)),
      experimentId: r.experiment_id,
      matchupId: r.matchup_id,
      deckVersionIds: [r.a, r.b],
      engineCommit: r.engine_commit,
    };
  }

  resultRows(experimentId: string, opts: { limit?: number; offset?: number; outcome?: SimulationOutcome } = {}): ResultRow[] {
    return this.db.all<ResultRow>(
      `SELECT id AS resultId, game_index AS gameIndex, matchup_id AS matchupId, seed, outcome, winner_seat AS winnerSeat,
              starting_seat AS startingSeat, turns, duration_ms AS durationMs, win_condition AS winCondition, error,
              a_final_life AS aFinalLife, b_final_life AS bFinalLife, a_mulligans AS aMulligans, b_mulligans AS bMulligans,
              engine_commit AS engineCommit,
              EXISTS (SELECT 1 FROM simulation_logs l WHERE l.result_id = simulation_results.id) AS hasLog
         FROM simulation_results
        WHERE experiment_id = $experimentId AND ($outcome IS NULL OR outcome = $outcome)
        ORDER BY matchup_id, game_index
        LIMIT $limit OFFSET $offset`,
      { experimentId, outcome: opts.outcome ?? null, limit: opts.limit ?? -1, offset: opts.offset ?? 0 },
    );
  }

  engineCommits(experimentId: string): string[] {
    return this.db
      .all<{ c: string }>('SELECT DISTINCT engine_commit AS c FROM simulation_results WHERE experiment_id = $id', { id: experimentId })
      .map((r) => r.c);
  }

  delete(experimentId: string): void {
    this.db.run('DELETE FROM experiments WHERE id = $id', { id: experimentId });
  }

  /** Experiments referencing a deck version (used to explain why versions are kept). */
  experimentsUsingVersion(versionId: string): string[] {
    return this.db
      .all<{ id: string }>(
        'SELECT DISTINCT experiment_id AS id FROM experiment_matchups WHERE deck_version_a_id = $v OR deck_version_b_id = $v',
        { v: versionId },
      )
      .map((r) => r.id);
  }
}

export class SettingsRepository {
  constructor(private readonly db: Database) {}

  get<T>(key: string): T | undefined {
    const r = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = $key', { key });
    return r ? (JSON.parse(r.value) as T) : undefined;
  }

  set(key: string, value: unknown): void {
    this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES ($key, $value, $now)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      { key, value: JSON.stringify(value), now: nowIso() },
    );
  }
}
