import { describe, expect, it } from 'vitest';
import { parsePlainList, type GameCompleted, type GameEvent } from '@mana-lab/domain';
import { openStore } from '../src/index.js';

// Labelled unit-test fixture: hand-written event and outcome shapes, not engine output.
const event = (sequence: number, type: GameEvent['type'], turn = 1): GameEvent => ({
  gameId: 'g1',
  sequence,
  turn,
  phase: 'precombat_main',
  step: 'main',
  type,
  payload: {},
  forgeEvent: 'Fixture',
});

describe('played games', () => {
  function setup() {
    const s = openStore(':memory:');
    const a = s.decks.create(parsePlainList('4 Counterspell\n56 Island', 'Blue'));
    const b = s.decks.create(parsePlainList('4 Lightning Bolt\n56 Mountain', 'Red'));
    s.games.create({
      id: 'g1',
      mode: 'human_vs_ai',
      engineVersion: '2.0.16',
      engineCommit: 'abc123',
      seed: null,
      perspective: 'p0',
      players: [
        { seat: 0, name: 'You', controller: 'human', aiProfile: null, deckVersionId: a.version.id, forgePlayerId: 'p0' },
        { seat: 1, name: 'Forge AI', controller: 'ai', aiProfile: 'Default', deckVersionId: b.version.id, forgePlayerId: 'p1' },
      ],
    });
    return { s, a, b };
  }

  it('records deck versions, the Forge commit, events and the outcome', () => {
    const { s, a } = setup();
    s.games.appendEvents('g1', [event(1, 'game_started'), event(2, 'land_played')]);
    s.games.appendEvents('g1', [event(2, 'land_played'), event(3, 'spell_cast', 2)]); // duplicates ignored
    const completed: GameCompleted = {
      gameId: 'g1',
      status: 'completed',
      outcome: 'win',
      winnerSeat: 0,
      winnerPlayerId: 'p0',
      reason: 'AllOpponentsLost',
      turns: 9,
      durationMs: 123_456.7,
      error: null,
      players: [
        { seat: 0, playerId: 'p0', life: 7, mulligans: 0, lossReason: null },
        { seat: 1, playerId: 'p1', life: 0, mulligans: 1, lossReason: 'LifeReachedZero' },
      ],
    };
    s.games.complete('g1', completed);
    const g = s.games.get('g1')!;
    expect(g).toMatchObject({ status: 'completed', outcome: 'win', winnerSeat: 0, totalTurns: 9, durationMs: 123_457, engineCommit: 'abc123', eventCount: 3 });
    expect(g.players.map((p) => [p.deckName, p.versionNumber, p.controller, p.finalLife, p.mulligans])).toEqual([
      ['Blue', 1, 'human', 7, 0],
      ['Red', 1, 'ai', 0, 1],
    ]);
    expect(g.players[0]?.deckVersionId).toBe(a.version.id);
    expect(g.players.map((p) => p.lossReason)).toEqual([null, 'LifeReachedZero']);
    expect(s.games.events('g1').map((e) => e.sequence)).toEqual([1, 2, 3]);
    expect(s.games.list().map((x) => x.id)).toEqual(['g1']);
  });

  it('never turns a cancelled or crashed game into a loss', () => {
    const { s } = setup();
    s.games.complete('g1', {
      gameId: 'g1',
      status: 'cancelled',
      outcome: 'cancelled',
      winnerSeat: 1,
      winnerPlayerId: 'p1',
      reason: null,
      turns: 3,
      durationMs: 10,
      error: null,
      players: [],
    });
    expect(s.games.get('g1')).toMatchObject({ status: 'cancelled', outcome: 'cancelled', winnerSeat: null });
  });

  it('marks games left running by a previous session as interrupted', () => {
    const { s } = setup();
    expect(s.games.interruptStale()).toBe(1);
    expect(s.games.get('g1')?.status).toBe('interrupted');
    s.games.fail('g1', 'error', 'engine exited');
    expect(s.games.get('g1')?.status).toBe('interrupted'); // only running games can fail
  });
});
