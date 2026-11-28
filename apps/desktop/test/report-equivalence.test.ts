import { describe, expect, it } from 'vitest';
import { cardAggregates, cardPerformance, cardPerformanceFromCounts, summarizeMatchup } from '@mana-lab/analytics';
import { openStore } from '@mana-lab/database';
import { parsePlainList, type SimulationGameResult, type SimulationOutcome } from '@mana-lab/domain';

// Labelled unit-test fixture: synthetic results (not engine output) covering decisive and excluded
// games, both seats, and results recorded before the spec 12.2 fields existed.
function result(i: number, a: string, b: string): SimulationGameResult {
  const outcomes: SimulationOutcome[] = ['win', 'win', 'win', 'draw', 'turn_limit', 'win', 'timeout', 'win'];
  const outcome = outcomes[i % outcomes.length]!;
  const winnerSeat = outcome === 'win' ? (i * 7) % 3 === 0 ? 1 : 0 : null;
  const cards = (seat: number) =>
    Object.fromEntries(
      ['Island', 'Counterspell', 'Psychic Venom', 'Power Sink', 'Lightning Bolt'].map((name, k) => {
        const base = { drawn: (i + k + seat) % 3, openingHand: (i + k) % 2, cast: (i * k + seat) % 2, landsPlayed: name === 'Island' ? (i % 4) : 0 };
        // Every fifth game predates the spec 12.2 fields.
        return [name, i % 5 === 0 ? base : { ...base, resolved: base.cast ? (i + k) % 2 : 0, castTurnSum: base.cast * (3 + k), damageToPlayers: (i + k) % 4, damageToCreatures: k % 2, unusedAtEnd: (i + seat) % 2 }];
      }),
    );
  return {
    simulationId: 'synthetic',
    gameIndex: i,
    seed: String(i),
    outcome,
    winnerSeat,
    winnerDeckId: winnerSeat === null ? null : winnerSeat === 0 ? a : b,
    startingSeat: i % 2,
    turns: 8 + (i % 13),
    durationMs: 900 + i,
    winCondition: outcome === 'win' ? 'AllOpponentsLost' : null,
    error: null,
    players: [
      { seat: 0, deckId: a, finalLife: winnerSeat === 0 ? 7 : 0, poison: 0, mulligans: i % 3 === 0 ? 1 : 0, lossReason: null, cards: cards(0) },
      { seat: 1, deckId: b, finalLife: winnerSeat === 1 ? 4 : 0, poison: 0, mulligans: i % 4 === 0 ? 2 : 0, lossReason: null, cards: cards(1) },
    ],
  };
}

describe('fast experiment report equals the full computation', () => {
  it('running card totals, their rebuild and the column summary agree with analytics over whole results', () => {
    const store = openStore(':memory:');
    const a = store.decks.create(parsePlainList('4 Counterspell\n56 Island', 'Blue')).version.id;
    const b = store.decks.create(parsePlainList('4 Lightning Bolt\n56 Mountain', 'Red')).version.id;
    const exp = store.experiments.create(
      { name: 'eq', deckVersionIds: [a, b], mode: 'head_to_head', gamesPerMatchup: 120, startingPlayer: 'alternating', baseSeed: '1', timeoutMs: 1000, workers: 1, logging: 'summary', aiProfileIds: ['', ''], batchSize: 50 },
      [{ deckVersionAId: a, deckVersionBId: b, games: 120 }],
    );
    const m = store.experiments.matchups(exp.id)[0]!;
    for (let i = 0; i < 120; i++) store.experiments.insertResult(exp.id, m.id, null, result(i, a, b), 'test');
    // A duplicate delivery must not count twice.
    store.experiments.insertResult(exp.id, m.id, null, result(3, a, b), 'test');

    const full = store.experiments.results({ matchupId: m.id });
    for (const [seat, deck] of [[0, a], [1, b]] as const) {
      const expected = cardAggregates(full, deck);
      expect(store.experiments.cardCounts(m.id, seat)).toEqual(expected);
      expect(cardPerformanceFromCounts(store.experiments.cardCounts(m.id, seat))).toEqual(cardPerformance(full, deck));
    }
    store.experiments.rebuildCardTotals();
    expect(store.experiments.cardCounts(m.id, 0)).toEqual(cardAggregates(full, a));
    expect(store.experiments.cardCounts(m.id, 1)).toEqual(cardAggregates(full, b));

    expect(summarizeMatchup(store.experiments.summaryResults(m.id), a, b)).toEqual(summarizeMatchup(full, a, b));

    // Deleting the experiment removes its totals.
    store.experiments.delete(exp.id);
    expect(store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_matchup_totals')!.n).toBe(0);
  });
});
