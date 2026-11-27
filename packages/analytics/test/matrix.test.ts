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
