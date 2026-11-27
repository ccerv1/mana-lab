/**
 * Scheduler against the real Forge engine (no mocked gameplay).
 * Requires `pnpm engine:build`; skipped when the bridge jar is missing.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cardCountsFromLog, gameReport, matchupMatrix, summarizeMatchup } from '@mana-lab/analytics';
import { openStore, type Store } from '@mana-lab/database';
import { parseDck } from '@mana-lab/domain';
import { missingArtifacts, resolveDevEnginePaths, type EngineClient } from '@mana-lab/engine-client';
import { EnginePool, type WorkerFactory } from '../src/main/engine-pool.js';
import { experimentPairs } from '../src/main/experiment-pairs.js';
import { ExperimentScheduler } from '../src/main/experiment-scheduler.js';
import { experimentDetail } from '../src/main/reports.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repo);
const deck = (n: string) => parseDck(readFileSync(path.join(repo, 'resources', 'decks', `${n}.dck`), 'utf8'));
const work = mkdtempSync(path.join(tmpdir(), 'manalab-sched-'));

const pool = new EnginePool({
  paths,
  javaPath: () => 'java',
  forgeHomeRoot: path.join(work, 'forge-home'),
  logDir: path.join(work, 'logs'),
});

function setup(games: number, opts: { workers?: number; timeoutMs?: number; batchSize?: number; maxTurns?: number; logging?: 'summary' | 'sampled' | 'full' } = {}) {
  const store = openStore(path.join(work, `db-${Math.random().toString(36).slice(2)}.sqlite`));
  const a = store.decks.create(deck('blue-tempo')).version.id;
  const b = store.decks.create(deck('dark-dreams')).version.id;
  const exp = store.experiments.create(
    {
      name: 'test',
      deckVersionIds: [a, b],
      mode: 'head_to_head',
      gamesPerMatchup: games,
      startingPlayer: 'alternating',
      baseSeed: '777',
      maxTurns: opts.maxTurns ?? 80,
      timeoutMs: opts.timeoutMs ?? 60_000,
      workers: opts.workers ?? 2,
      logging: opts.logging ?? 'summary',
      aiProfileIds: ['', ''],
      batchSize: opts.batchSize ?? 4,
    },
    [{ deckVersionAId: a, deckVersionBId: b, games }],
  );
  return { store, a, b, exp };
}

const scheduler = (store: Store, factory: WorkerFactory = pool) =>
  new ExperimentScheduler(store, factory, { batchSize: () => 4, heapMbPerWorker: () => 1024, progressIntervalMs: 0 });

describe.skipIf(missingArtifacts(paths).length > 0)('ExperimentScheduler (real engine)', () => {
  afterAll(async () => {
    await pool.shutdown();
  });

  it('records full logs whose events reconcile with the per-card statistics', async () => {
    const { store, exp } = setup(4, { logging: 'full', workers: 1 });
    expect(await scheduler(store).run(exp.id)).toBe('completed');
    const rows = store.experiments.resultRows(exp.id);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.hasLog === 1)).toBe(true);
    const results = store.experiments.results({ experimentId: exp.id });
    let compared = 0;
    for (const row of rows) {
      const log = store.experiments.simulationLog(row.resultId)!;
      expect(log.events.length).toBeGreaterThan(20);
      expect(log.snapshots.length).toBeGreaterThan(5);
      expect(log.truncated).toBe(false);
      const result = results.find((r) => r.gameIndex === row.gameIndex)!;
      expect(result.log).toBeUndefined(); // the log is stored separately, not in raw_json
      const seatIds = log.snapshots[0]!.state.players.map((p) => p.id);
      for (const seat of [0, 1] as const) {
        const fromEvents = cardCountsFromLog(log, seatIds[seat]!);
        const telemetry = result.players.find((p) => p.seat === seat)!.cards ?? {};
        for (const card of new Set([...Object.keys(fromEvents), ...Object.keys(telemetry)])) {
          const e = fromEvents[card] ?? { drawn: 0, openingHand: 0, cast: 0, landsPlayed: 0 };
          const t = telemetry[card] ?? { drawn: 0, openingHand: 0, cast: 0, landsPlayed: 0 };
          const counted = (x: typeof e) => ({ card, drawn: x.drawn, openingHand: x.openingHand, cast: x.cast, landsPlayed: x.landsPlayed });
          expect(counted(e)).toEqual(counted(t));
          compared++;
        }
      }
      // The report's final life totals agree with the result Forge reported.
      const report = gameReport(log, seatIds);
      // Attributed damage is a conservative subset of what each card dealt the opponent in the log.
      for (const seat of [0, 1] as const) {
        const opponent = seatIds[1 - seat]!;
        const telemetry = result.players.find((p) => p.seat === seat)!.cards ?? {};
        for (const [card, t] of Object.entries(telemetry)) {
          const logged = report.damageTaken[opponent]?.find((d) => d.source === card)?.amount ?? 0;
          expect(t.damageToPlayers ?? 0, `${card} damage to the opponent`).toBeLessThanOrEqual(logged);
        }
      }
      const last = report.life.at(-1)!.life;
      expect([last[seatIds[0]!], last[seatIds[1]!]]).toEqual([result.players[0]!.finalLife, result.players[1]!.finalLife]);
    }
    expect(compared).toBeGreaterThan(20);
    const size = store.db.get<{ n: number }>('SELECT AVG(length(events_gz) + length(snapshots_gz)) AS n FROM simulation_logs')!.n;
    console.log(`recorded log size: ${(size / 1024).toFixed(0)} KB per game`);
  });

  it('runs a round robin and summarizes it as a matrix; a re-run is compared game by game', async () => {
    const store = openStore(path.join(work, `db-rr-${Math.random().toString(36).slice(2)}.sqlite`));
    const ids = ['blue-tempo', 'dark-dreams', 'green-aggro'].map((n) => store.decks.create(deck(n)).version.id);
    const pairs = experimentPairs({ mode: 'round_robin', deckVersionIds: ids });
    const base = {
      name: 'rr',
      deckVersionIds: ids,
      mode: 'round_robin' as const,
      gamesPerMatchup: 4,
      startingPlayer: 'alternating' as const,
      baseSeed: '4242',
      maxTurns: 60,
      timeoutMs: 60_000,
      workers: 2,
      logging: 'summary' as const,
      aiProfileIds: ['', ''],
      batchSize: 4,
    };
    const exp = store.experiments.create(base, pairs.map(([a, b]) => ({ deckVersionAId: a, deckVersionBId: b, games: 4 })));
    expect(await scheduler(store).run(exp.id)).toBe('completed');
    const detail = experimentDetail(store, exp.id, null);
    expect(detail.matchups).toHaveLength(3);
    const mx = matchupMatrix(detail.matchups.map((m) => ({ deckA: { id: m.deckA.versionId, name: m.deckA.name }, deckB: { id: m.deckB.versionId, name: m.deckB.name }, winsA: m.summary.winsA, winsB: m.summary.winsB })));
    expect(mx.decks).toHaveLength(3);
    // Every decisive game counts once as a win and once as a loss across the standings.
    const totals = mx.standings.reduce((t, s) => ({ w: t.w + s.wins, l: t.l + s.losses }), { w: 0, l: 0 });
    expect(totals.w).toBe(totals.l);
    expect(totals.w).toBe(detail.matchups.reduce((n, m) => n + m.summary.decisiveGames, 0));

    // Re-run with the same deck versions and seeds.
    const rerun = store.experiments.create({ ...base, name: 'rr (re-run)', reproduces: exp.id }, pairs.map(([a, b]) => ({ deckVersionAId: a, deckVersionBId: b, games: 4 })));
    expect(await scheduler(store).run(rerun.id)).toBe('completed');
    const r = experimentDetail(store, rerun.id, null).reproduction!;
    expect(r.originalId).toBe(exp.id);
    expect(r.compared).toBe(12);
    expect(r.identical).toBeLessThanOrEqual(r.sameWinner);
    console.log(`re-run: ${r.identical}/${r.compared} identical, ${r.sameWinner}/${r.compared} same result`);
  });

  it('runs an experiment across workers and persists every game once', async () => {
    const { store, a, b, exp } = setup(12);
    const s = scheduler(store);
    const progress: number[] = [];
    s.on('progress', (p) => progress.push(p.recordedGames));
    expect(await s.run(exp.id)).toBe('completed');
    const results = store.experiments.results({ experimentId: exp.id });
    expect(results.map((r) => r.gameIndex)).toEqual([...Array(12).keys()]);
    // seats alternate by game index; seeds derive from the base seed
    expect(results.map((r) => r.startingSeat)).toEqual(results.map((r) => r.gameIndex % 2));
    expect(results.map((r) => r.seed)).toEqual(results.map((r) => String(777 + r.gameIndex)));
    expect(results.every((r) => r.players[0]?.deckId === a && r.players[1]?.deckId === b)).toBe(true);
    const e = store.experiments.get(exp.id)!;
    expect(e.engineCommit).toBe(paths.forgePin.commit);
    expect(store.experiments.engineCommits(exp.id)).toEqual([paths.forgePin.commit]);
    expect(progress.at(-1)).toBe(12);
    const runs = store.db.all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM simulation_runs WHERE experiment_id = $id GROUP BY status", { id: exp.id });
    expect(runs).toEqual([{ status: 'completed', n: 3 }]);
    const summary = summarizeMatchup(results, a, b);
    expect(summary.winsA + summary.winsB + summary.excludedGames).toBe(12);
  });

  it('cancels, keeps recorded games, and resumes only the missing ones', async () => {
    const { store, exp } = setup(24, { batchSize: 3 });
    const s = scheduler(store);
    const firstRun = s.run(exp.id);
    await new Promise<void>((resolve) => {
      s.on('progress', (p) => {
        if (p.recordedGames >= 5) resolve();
      });
    });
    s.cancel(exp.id);
    expect(await firstRun).toBe('cancelled');
    const afterCancel = store.experiments.completedIndices(store.experiments.matchups(exp.id)[0]!.id);
    expect(afterCancel.size).toBeGreaterThanOrEqual(5);
    expect(afterCancel.size).toBeLessThan(24);
    expect(store.experiments.get(exp.id)?.status).toBe('cancelled');

    expect(await s.run(exp.id)).toBe('completed');
    const results = store.experiments.results({ experimentId: exp.id });
    expect(results.map((r) => r.gameIndex)).toEqual([...Array(24).keys()]);
    expect(results.every((r) => r.outcome !== 'cancelled')).toBe(true);
  });

  it('records timeouts as excluded games, never as losses', async () => {
    const { store, a, b, exp } = setup(3, { workers: 1, timeoutMs: 150 });
    const status = await scheduler(store).run(exp.id);
    expect(['completed', 'failed']).toContain(status);
    const results = store.experiments.results({ experimentId: exp.id });
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((r) => r.outcome === 'timeout')).toBe(true);
    const summary = summarizeMatchup(results, a, b);
    expect(summary.outcomes.timeout).toBeGreaterThan(0);
    expect(summary.winsA + summary.winsB).toBe(results.filter((r) => r.outcome === 'win').length);
    expect(store.experiments.counts(exp.id).outcomes.timeout).toBe(summary.outcomes.timeout);
  });

  it('replaces a crashed worker and retries its missing games', async () => {
    const { store, exp } = setup(8, { workers: 1, batchSize: 8 });
    let killed = false;
    // Test double around the real pool: kills the first worker's JVM after it reports two games.
    const crashing: WorkerFactory = {
      startWorker: async (i, heap) => {
        const client: EngineClient = await pool.startWorker(i, heap);
        if (!killed) {
          let seen = 0;
          client.on('simulation.gameCompleted', () => {
            if (++seen === 2 && !killed) {
              killed = true;
              client.kill();
            }
          });
        }
        return client;
      },
      stopWorker: (c) => pool.stopWorker(c),
    };
    expect(await scheduler(store, crashing).run(exp.id)).toBe('completed');
    expect(killed).toBe(true);
    const results = store.experiments.results({ experimentId: exp.id });
    expect(results.map((r) => r.gameIndex)).toEqual([...Array(8).keys()]);
    const runs = store.db.all<{ status: string; attempt: number }>('SELECT status, attempt FROM simulation_runs WHERE experiment_id = $id ORDER BY started_at', { id: exp.id });
    expect(runs[0]).toMatchObject({ status: 'failed', attempt: 1 });
    expect(runs.slice(1).every((r) => r.status === 'completed' && r.attempt === 2)).toBe(true);
  });
});
