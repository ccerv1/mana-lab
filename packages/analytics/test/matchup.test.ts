import type { SimulationGameResult, SimulationOutcome } from '@mana-lab/domain';
import { describe, expect, it } from 'vitest';
import { cardPerformance, summarizeMatchup } from '../src/index.js';

// Explicitly labelled synthetic fixtures for unit testing the aggregation, not engine output.
function game(
  i: number,
  outcome: SimulationOutcome,
  winnerSeat: number | null,
  startingSeat: number,
  cardsA: Record<string, [number, number, number]> = {},
): SimulationGameResult {
  return {
    simulationId: 'synthetic',
    gameIndex: i,
    seed: null,
    outcome,
    winnerSeat,
    winnerDeckId: winnerSeat === null ? null : winnerSeat === 0 ? 'A' : 'B',
    startingSeat,
    turns: 10 + i,
    durationMs: 1000,
    winCondition: outcome === 'win' ? 'AllOpponentsLost' : null,
    error: outcome === 'error' ? 'boom' : null,
    players: [
      {
        seat: 0,
        deckId: 'A',
        finalLife: winnerSeat === 0 ? 7 : 0,
        poison: 0,
        mulligans: i % 3 === 0 ? 1 : 0,
        lossReason: null,
        cards: Object.fromEntries(
          Object.entries(cardsA).map(([k, [drawn, opening, cast]]) => [k, { drawn, openingHand: opening, cast, landsPlayed: 0 }]),
        ),
      },
      { seat: 1, deckId: 'B', finalLife: winnerSeat === 1 ? 12 : 0, poison: 0, mulligans: 0, lossReason: null },
    ],
  };
}

describe('summarizeMatchup', () => {
  const results = [
    game(0, 'win', 0, 0),
    game(1, 'win', 1, 1),
    game(2, 'win', 0, 1),
    game(3, 'win', 0, 0),
    game(4, 'timeout', null, 0),
    game(5, 'error', null, 1),
    game(6, 'draw', null, 0),
    game(7, 'turn_limit', null, 1),
  ];

  it('never counts failures as losses', () => {
    const s = summarizeMatchup(results, 'A', 'B');
    expect(s.totalGames).toBe(8);
    expect(s.decisiveGames).toBe(4);
    expect(s.winsA).toBe(3);
    expect(s.winsB).toBe(1);
    expect(s.excludedGames).toBe(4);
    expect(s.outcomes).toMatchObject({ timeout: 1, error: 1, draw: 1, turn_limit: 1 });
    expect(s.winRateA.point).toBeCloseTo(0.75);
  });

  it('splits by starting position', () => {
    const s = summarizeMatchup(results, 'A', 'B');
    expect(s.onThePlayA).toMatchObject({ games: 2, wins: 2 });
    expect(s.onTheDrawA).toMatchObject({ games: 2, wins: 1 });
  });

  it('is symmetric when viewed from the other deck', () => {
    const b = summarizeMatchup(results, 'B', 'A');
    expect(b.winsA).toBe(1);
    expect(b.onThePlayA.games + b.onTheDrawA.games).toBe(4);
  });

  it('reports draw rate over completed games only', () => {
    const s = summarizeMatchup(results, 'A', 'B');
    // completed: 4 wins + draw + turn_limit = 6
    expect(s.drawRate).toBeCloseTo(2 / 6);
    expect(s.turns.histogram.length).toBe(6);
    // decisive games only, split by winner: games 0 (A), 1 (B), 2 (A), 3 (A) at turns 10..13
    expect(s.decisiveTurns).toEqual([
      { turns: 10, winsA: 1, winsB: 0 },
      { turns: 11, winsA: 0, winsB: 1 },
      { turns: 12, winsA: 1, winsB: 0 },
      { turns: 13, winsA: 1, winsB: 0 },
    ]);
  });
});

describe('cardPerformance', () => {
  it('aggregates draw, cast and conditional win rates over decisive games', () => {
    const results = [
      game(0, 'win', 0, 0, { 'Power Sink': [1, 1, 1], 'Pirate Ship': [1, 0, 0] }),
      game(1, 'win', 1, 1, { 'Power Sink': [2, 0, 1] }),
      game(2, 'win', 0, 0, { 'Pirate Ship': [1, 1, 1] }),
      game(3, 'timeout', null, 0, { 'Power Sink': [1, 1, 1] }),
    ];
    const perf = cardPerformance(results, 'A');
    const sink = perf.find((c) => c.card === 'Power Sink');
    expect(sink).toBeDefined();
    expect(sink?.games).toBe(3);
    expect(sink?.gamesDrawn).toBe(2);
    expect(sink?.copiesDrawn).toBe(3);
    expect(sink?.copiesCast).toBe(2);
    expect(sink?.castConversion).toBeCloseTo(2 / 3);
    expect(sink?.winRateWhenDrawn.point).toBeCloseTo(0.5);
    const ship = perf.find((c) => c.card === 'Pirate Ship');
    expect(ship?.gamesCast).toBe(1);
    expect(ship?.winRateWhenCast.point).toBe(1);
  });

  it('reports spec 12.2 metrics only from results that carry them', () => {
    const extended = (i: number, winner: number, stat: Partial<NonNullable<SimulationGameResult['players'][number]['cards']>[string]>) => {
      const g = game(i, 'win', winner, 0, {});
      g.players[0]!.cards = { 'Psychic Venom': { drawn: 1, openingHand: 0, cast: 1, landsPlayed: 0, ...stat } };
      return g;
    };
    const results = [
      extended(0, 0, { resolved: 1, castTurnSum: 3, damageToPlayers: 6, damageToCreatures: 0, unusedAtEnd: 0 }),
      extended(1, 1, { cast: 2, resolved: 1, castTurnSum: 9, damageToPlayers: 2, damageToCreatures: 1, unusedAtEnd: 1, drawn: 3 }),
      // An older result without the fields: counted for draws and casts, not for the new metrics.
      game(2, 'win', 0, 0, { 'Psychic Venom': [1, 1, 1] }),
    ];
    const venom = cardPerformance(results, 'A').find((c) => c.card === 'Psychic Venom')!;
    expect(venom.copiesCast).toBe(4);
    expect(venom.resolutionRate).toBeCloseTo(2 / 3); // 2 of 3 casts in results that record it
    expect(venom.averageCastTurn).toBeCloseTo(12 / 3);
    expect(venom.damageToPlayersPerGame).toBeCloseTo(4);
    expect(venom.damageToCreaturesPerGame).toBeCloseTo(0.5);
    expect(venom.unusedPerGame).toBeCloseTo(0.5);
    const old = cardPerformance([game(0, 'win', 0, 0, { 'Pirate Ship': [1, 0, 1] })], 'A')[0]!;
    expect(Number.isNaN(old.resolutionRate)).toBe(true);
    expect(Number.isNaN(old.damageToPlayersPerGame)).toBe(true);
  });
});
