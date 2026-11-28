import { describe, expect, it } from 'vitest';
import { matchupMatrix } from '../src/index.js';

// Labelled unit-test fixture: hand-written win counts, not engine output.
const d = (id: string) => ({ id, name: id.toUpperCase() });

describe('matchup matrix', () => {
  const m = matchupMatrix([
    { deckA: d('a'), deckB: d('b'), winsA: 60, winsB: 40 },
    { deckA: d('a'), deckB: d('c'), winsA: 30, winsB: 70 },
    { deckA: d('b'), deckB: d('c'), winsA: 50, winsB: 50 },
  ]);

  it('fills both directions of every matchup and leaves the diagonal empty', () => {
    expect(m.cells.a!.b).toMatchObject({ wins: 60, losses: 40 });
    expect(m.cells.b!.a).toMatchObject({ wins: 40, losses: 60 });
    expect(m.cells.a!.b!.winRate.point).toBeCloseTo(0.6);
    expect(m.cells.b!.a!.winRate.point).toBeCloseTo(0.4);
    expect(m.cells.a!.a).toBeUndefined();
  });

  it('pools decisive games into standings, best first', () => {
    expect(m.standings.map((s) => [s.id, s.wins, s.losses])).toEqual([
      ['c', 120, 80],
      ['a', 90, 110], // tie: by name
      ['b', 90, 110],
    ]);
    expect(m.standings[0]!.winRate.low).toBeGreaterThan(0.5);
  });
});

describe('difference intervals', () => {
  it('matches Newcombe (1998) example and stays inside [-1, 1]', async () => {
    const { differenceInterval, weightedDifferenceInterval } = await import('../src/index.js');
    // Newcombe 1998, Table II example (56/70 vs 48/80): difference 0.2, 95% CI 0.0524 to 0.3339.
    const d = differenceInterval(56, 70, 48, 80);
    expect(d.point).toBeCloseTo(0.2, 6);
    expect(d.low).toBeCloseTo(0.0524, 3);
    expect(d.high).toBeCloseTo(0.3339, 3);
    expect(Number.isNaN(differenceInterval(1, 0, 1, 2).point)).toBe(true);
    // One pair: exactly Newcombe.
    expect(weightedDifferenceInterval([{ weight: 1, a: { wins: 56, n: 70 }, b: { wins: 48, n: 80 } }])).toEqual(d);
    // Small samples at 0%: 2/4 vs 0/4 is not evidence of an improvement (Wald would say +1 to +99).
    const tiny = weightedDifferenceInterval([{ weight: 1, a: { wins: 2, n: 4 }, b: { wins: 0, n: 4 } }]);
    expect(tiny.low).toBeLessThan(0);
    const two = weightedDifferenceInterval([
      { weight: 1, a: { wins: 2, n: 4 }, b: { wins: 0, n: 4 } },
      { weight: 1, a: { wins: 3, n: 4 }, b: { wins: 2, n: 4 } },
    ]);
    expect(two.point).toBeCloseTo(0.375, 6);
    expect(two.low).toBeLessThan(0);
    // Large samples: close to the Wald interval.
    const big = weightedDifferenceInterval([
      { weight: 2, a: { wins: 560, n: 1000 }, b: { wins: 500, n: 1000 } },
      { weight: 1, a: { wins: 500, n: 1000 }, b: { wins: 500, n: 1000 } },
    ]);
    expect(big.point).toBeCloseTo(0.04, 6);
    const wald = 1.959964 * Math.sqrt((4 / 9) * ((0.56 * 0.44 + 0.25) / 1000) + (1 / 9) * (0.5 / 1000));
    expect(big.high - big.low).toBeCloseTo(2 * wald, 3);
    expect(Number.isNaN(weightedDifferenceInterval([{ weight: 1, a: { wins: 1, n: 2 }, b: { wins: 0, n: 0 } }, { weight: 1, a: { wins: 1, n: 2 }, b: { wins: 1, n: 2 } }]).point)).toBe(true);
  });
});
