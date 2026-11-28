import { describe, expect, it } from 'vitest';
import { measuredGamesPerMinute } from '../src/renderer/src/lib/throughput.js';

// Labelled unit-test fixture: hand-written experiment timings.
const exp = (games: number, minutes: number, end: string, status = 'completed') => ({
  status,
  gamesRecorded: games,
  startedAt: new Date(Date.parse(end) - minutes * 60_000).toISOString(),
  completedAt: end,
});

describe('measured throughput', () => {
  it('takes the median rate of recent completed experiments with enough games', () => {
    const r = measuredGamesPerMinute([
      exp(100, 2, '2026-01-05T00:00:00Z'), // 50/min
      exp(300, 5, '2026-01-04T00:00:00Z'), // 60/min
      exp(100, 1, '2026-01-03T00:00:00Z'), // 100/min
      exp(10, 1, '2026-01-06T00:00:00Z'), // too few games
      exp(500, 1, '2026-01-07T00:00:00Z', 'cancelled'), // not completed
    ]);
    expect(r).toEqual({ gamesPerMinute: 60, basis: 3 });
    expect(measuredGamesPerMinute([])).toBeNull();
  });
});
