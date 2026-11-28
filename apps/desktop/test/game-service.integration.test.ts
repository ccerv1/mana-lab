/**
 * GameService against the real Forge engine: a complete human-vs-AI game driven through the
 * service (as the battlefield UI does), concession, abandonment, persistence and hidden
 * information. Requires `pnpm engine:build`; skipped when the bridge jar is missing.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openStore } from '@mana-lab/database';
import { parseDck } from '@mana-lab/domain';
import { missingArtifacts, resolveDevEnginePaths } from '@mana-lab/engine-client';
import { RobotPlayer } from '../../../packages/engine-client/test/robot-player.js';
import { EnginePool } from '../src/main/engine-pool.js';
import { GameService, type PlayEvent } from '../src/main/game-service.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repo);
const deck = (n: string) => parseDck(readFileSync(path.join(repo, 'resources', 'decks', `${n}.dck`), 'utf8'));
const work = mkdtempSync(path.join(tmpdir(), 'manalab-games-'));
const pool = new EnginePool({ paths, javaPath: () => 'java', forgeHomeRoot: path.join(work, 'forge-home'), logDir: path.join(work, 'logs') });

function setup() {
  const store = openStore(path.join(work, `db-${Math.random().toString(36).slice(2)}.sqlite`));
  const blue = store.decks.create(deck('blue-tempo')).version.id;
  const dark = store.decks.create(deck('dark-dreams')).version.id;
  const service = new GameService({ store, startEngine: () => pool.startGameEngine(), stopEngine: (c) => pool.stopGameEngine(c) });
  const events: PlayEvent[] = [];
  service.on('event', (e) => events.push(e));
  const finished = () =>
    new Promise<PlayEvent>((resolve) => {
      const on = (e: PlayEvent) => {
        if (e.type === 'play.completed' || e.type === 'play.failed') {
          service.off('event', on);
          resolve(e);
        }
      };
      service.on('event', on);
    });
  return { store, blue, dark, service, events, finished };
}

describe.skipIf(missingArtifacts(paths).length > 0)('GameService (real engine)', () => {
  afterAll(async () => {
    await pool.shutdown();
  });

  it('plays a complete game against Forge AI and records it', async () => {
    const { store, blue, dark, service, events, finished } = setup();
    const robot = new RobotPlayer(11);
    service.on('event', (e) => {
      if (e.type !== 'play.decision' || !e.decision) return;
      const turn = service.snapshot()?.state?.turn ?? 0;
      void service.submit(robot.answer(e.decision, turn)).catch(() => undefined); // stale answers are superseded
    });
    const done = finished();
    const started = await service.start({
      mode: 'human_vs_ai',
      seats: [
        { deckVersionId: blue, controller: 'human' },
        { deckVersionId: dark, controller: 'ai', aiProfile: 'Default' },
      ],
      seed: 21,
    });
    expect(started.seats.map((s) => [s.deckName, s.versionNumber, s.controller])).toEqual([
      ['Blue Tempo', 1, 'human'],
      ['Dark Dreams', 1, 'ai'],
    ]);
    await expect(service.start({ mode: 'human_vs_ai', seats: [{ deckVersionId: blue, controller: 'human' }, { deckVersionId: dark, controller: 'ai' }] })).rejects.toThrow(
      /already in progress/,
    );
    const end = await done;
    expect(end.type).toBe('play.completed');
    const snap = service.snapshot()!;
    expect(['win', 'draw']).toContain(snap.completed?.outcome);
    expect(snap.decision).toBeNull();

    // Hidden information: every state sent for the human hides the AI's hand.
    const human = started.seats[0]!.playerId;
    const ai = started.seats[1]!.playerId;
    const states = events.flatMap((e) => (e.type === 'play.state' ? [e.state] : []));
    expect(states.length).toBeGreaterThan(10);
    expect(states.every((s) => s.perspective === human && s.players.find((p) => p.id === ai)?.hand === undefined)).toBe(true);
    const relayed = events.flatMap((e) => (e.type === 'play.events' ? e.events : []));
    expect(relayed.filter((e) => e.type === 'card_drawn' && e.playerId === ai).every((e) => e.payload.cardName === undefined)).toBe(true);

    // Recorded: exact deck versions, Forge commit, outcome and the full event log.
    const row = store.games.get(started.gameId)!;
    expect(row).toMatchObject({ mode: 'human_vs_ai', status: 'completed', outcome: snap.completed!.outcome, engineCommit: paths.forgePin.commit });
    expect(row.players.map((p) => p.deckVersionId)).toEqual([blue, dark]);
    expect(row.eventCount).toBe(relayed.length);
    expect(store.games.events(started.gameId).map((e) => e.sequence)).toEqual(relayed.map((e) => e.sequence));
    service.close();
    expect(service.snapshot()).toBeNull();
  });

  it('records a concession as a win for the AI, and an abandoned game as no result', async () => {
    const { store, blue, dark, service, finished } = setup();
    const firstDecision = new Promise<void>((resolve) => service.once('event', function wait(e) {
      if (e.type === 'play.decision' && e.decision) resolve();
      else service.once('event', wait);
    }));
    let done = finished();
    const g1 = await service.start({ mode: 'human_vs_ai', seats: [{ deckVersionId: dark, controller: 'human' }, { deckVersionId: blue, controller: 'ai' }] });
    await firstDecision;
    await service.concede();
    await done;
    expect(store.games.get(g1.gameId)).toMatchObject({ status: 'completed', outcome: 'win', winnerSeat: 1 });
    service.close();

    done = finished();
    const g2 = await service.start({ mode: 'human_vs_ai', seats: [{ deckVersionId: dark, controller: 'human' }, { deckVersionId: blue, controller: 'ai' }] });
    await service.cancel();
    await done;
    expect(store.games.get(g2.gameId)).toMatchObject({ status: 'cancelled', outcome: 'cancelled', winnerSeat: null });
    service.close();
    expect(store.games.list().map((g) => g.id)).toEqual(expect.arrayContaining([g1.gameId, g2.gameId]));
  });
});
