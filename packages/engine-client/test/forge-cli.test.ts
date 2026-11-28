import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ForgeCliOutputParser, parseForgeSimOutput } from '../src/index.js';

const fixture = path.resolve(import.meta.dirname, '../../../fixtures/simulations/forge-cli-sim-100-quiet.txt');

describe('parseForgeSimOutput', () => {
  it('parses the recorded 100-game Forge 2.0.16 run', () => {
    const s = parseForgeSimOutput(readFileSync(fixture, 'utf8'));
    expect(s.header).toBe('Ai(1)-Blue Tempo vs Ai(2)-Dark Dreams - 100 games of Constructed');
    expect(s.games).toHaveLength(100);
    expect(s.games.map((g) => g.gameNumber)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    const seat0 = s.games.filter((g) => g.winnerSeat === 0).length;
    const seat1 = s.games.filter((g) => g.winnerSeat === 1).length;
    expect(seat0 + seat1).toBe(100);
    expect(seat0).toBe(59);
    expect(s.games.every((g) => g.lastTurn !== null && g.lastTurn > 0)).toBe(true);
    expect(s.exceptions).toBe(0);
  });

  it('flags clock-expired games that Forge prints as draws', () => {
    const p = new ForgeCliOutputParser();
    p.push('Stopping slow match as draw');
    const r = p.push('Game Result: Game 3 ended in a Draw! Took 120000 ms.');
    expect(r).toMatchObject({ gameNumber: 3, draw: true, timedOut: true, winner: null });
    const r2 = p.push('Game Result: Game 4 ended in a Draw! Took 5000 ms.');
    expect(r2?.timedOut).toBe(false);
  });
});
