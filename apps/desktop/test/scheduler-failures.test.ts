import { describe, expect, it } from 'vitest';
import { openStore } from '@mana-lab/database';
import { parsePlainList, type SimulationBatchInput, type SimulationGameResult } from '@mana-lab/domain';
import type { EngineClient } from '@mana-lab/engine-client';
import type { WorkerFactory } from '../src/main/engine-pool.js';
import { ExperimentScheduler } from '../src/main/experiment-scheduler.js';

// Labelled unit-test fixture: a fake worker reporting synthetic results (not engine output), so the
// scheduler's failure handling can be tested without Java (spec 20.3: database write failure).
function syntheticResult(input: SimulationBatchInput, gameIndex: number): SimulationGameResult {
  return {
    simulationId: input.simulationId ?? 'fake',
    gameIndex,
    seed: null,
    outcome: 'win',
    winnerSeat: gameIndex % 2,
    winnerDeckId: input.decks[gameIndex % 2]!.id,
    startingSeat: gameIndex % 2,
    turns: 10,
    durationMs: 1,
    winCondition: 'AllOpponentsLost',
    error: null,
    players: [0, 1].map((seat) => ({ seat, deckId: input.decks[seat]!.id, finalLife: seat === gameIndex % 2 ? 5 : 0, poison: 0, mulligans: 0, lossReason: null })),
  };
}

const fakeWorkers: WorkerFactory = {
  async startWorker() {
    const cancelled = new Set<string>();
    return {
      isAlive: true,
      capabilities: { forgeCommit: 'fake-commit', forgeVersion: 'fake' },
      async runSimulation(input: SimulationBatchInput, onGame?: (r: SimulationGameResult) => void) {
        const results: SimulationGameResult[] = [];
        for (let i = 0; i < input.games && !cancelled.has(input.simulationId!); i++) {
          const r = syntheticResult(input, (input.gameIndexOffset ?? 0) + i);
          results.push(r);
          onGame?.(r); // like the real client, a failing callback fails the batch
        }
        return { status: { simulationId: input.simulationId!, status: 'completed', completedGames: results.length, totalGames: input.games, winsBySeat: [0, 0], outcomes: {}, workerHealthy: true }, results };
      },
      async cancelSimulation(id: string) {
        cancelled.add(id);
      },
      kill() {},
    } as unknown as EngineClient;
  },
  async stopWorker() {},
} as unknown as WorkerFactory;

describe('scheduler failure handling', () => {
  it('stops a run whose results cannot be saved, keeps what was saved, and resumes later', async () => {
    const store = openStore(':memory:');
    const a = store.decks.create(parsePlainList('4 Counterspell\n56 Island', 'Blue')).version.id;
    const b = store.decks.create(parsePlainList('4 Lightning Bolt\n56 Mountain', 'Red')).version.id;
    const exp = store.experiments.create(
      { name: 'disk full', deckVersionIds: [a, b], mode: 'head_to_head', gamesPerMatchup: 12, startingPlayer: 'alternating', baseSeed: '1', timeoutMs: 10_000, workers: 1, logging: 'summary', aiProfileIds: ['', ''], batchSize: 4 },
      [{ deckVersionAId: a, deckVersionBId: b, games: 12 }],
    );
    const insert = store.experiments.insertResult.bind(store.experiments);
    let calls = 0;
    let diskFull = true;
    store.experiments.insertResult = (...args: Parameters<typeof insert>) => {
      calls++;
      if (diskFull && calls > 5) throw new Error('database or disk is full');
      return insert(...args);
    };
    const scheduler = new ExperimentScheduler(store, fakeWorkers, { batchSize: () => 4, heapMbPerWorker: () => 512, progressIntervalMs: 0 });

    expect(await scheduler.run(exp.id)).toBe('failed');
    const failed = store.experiments.get(exp.id)!;
    expect(failed.error).toMatch(/Game results could not be saved \(database or disk is full\)/);
    const counts = store.experiments.counts(exp.id);
    expect(counts.gamesRecorded).toBe(5); // everything saved before the failure is kept
    expect(calls).toBeLessThan(12); // the run stopped instead of playing on
    expect(counts.winsA + counts.winsB).toBe(5); // unsaved games are not counted at all

    diskFull = false;
    expect(await scheduler.run(exp.id)).toBe('completed');
    expect(store.experiments.counts(exp.id).gamesRecorded).toBe(12);
  });
});
