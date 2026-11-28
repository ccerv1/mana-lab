import { describe, expect, it } from 'vitest';
import type { MatchupRow } from '@mana-lab/database';
import { nameFromFile, parseDeckText } from '../src/main/deck-service.js';
import { batchesFromIndices, planBatches } from '../src/main/experiment-scheduler.js';
import { csvCell, safeFileName } from '../src/main/reports.js';
import { AppSettingsSchema, defaultSettings } from '../src/shared/settings.js';
import { Inputs } from '../src/shared/api.js';

const matchup: MatchupRow = { id: 'm', experimentId: 'e', position: 0, deckVersionAId: 'a', deckVersionBId: 'b', gamesRequested: 10 };

describe('batch planning', () => {
  it('splits all games into contiguous batches', () => {
    expect(planBatches(matchup, new Set(), 4).map((b) => [b.start, b.count])).toEqual([
      [0, 4],
      [4, 4],
      [8, 2],
    ]);
  });

  it('skips recorded games when resuming', () => {
    expect(planBatches(matchup, new Set([0, 1, 2, 5]), 4).map((b) => [b.start, b.count])).toEqual([
      [3, 2],
      [6, 4],
    ]);
  });

  it('groups retry indices and carries the attempt number', () => {
    const b = batchesFromIndices(matchup, [3, 4, 7, 8, 9], 2, 2);
    expect(b.map((x) => [x.start, x.count, x.attempt])).toEqual([
      [3, 2, 2],
      [7, 2, 2],
      [9, 1, 2],
    ]);
  });
});

describe('deck text', () => {
  it('detects Forge files and plain lists', () => {
    expect(parseDeckText('[metadata]\nName=X\n[Main]\n4 Island\n', 'f').name).toBe('X');
    expect(parseDeckText('[Main]\n4 Island\n', 'From File').name).toBe('From File');
    expect(parseDeckText('4 Island\n20 Swamp', 'Plain').main).toHaveLength(2);
  });

  it('derives names from file names', () => {
    expect(nameFromFile('/x/blue-tempo.dck')).toBe('blue tempo');
    expect(nameFromFile(undefined)).toBe('Imported deck');
  });
});

describe('exports', () => {
  it('escapes CSV cells', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('');
    expect(csvCell(42)).toBe('42');
  });

  it('makes safe file names', () => {
    expect(safeFileName('Blue / Dark: v2?')).toBe('Blue _ Dark_ v2_');
  });
});

describe('IPC input validation', () => {
  it('rejects malformed experiment requests', () => {
    expect(() => Inputs['experiments:create'].parse({ name: 'x' })).toThrow();
    expect(() =>
      Inputs['experiments:create'].parse({
        name: 'x',
        deckVersionAId: 'a',
        deckVersionBId: 'b',
        games: 0,
        startingPlayer: 'alternating',
        maxTurns: null,
        gameTimeoutMs: 60000,
        workers: 1,
        aiProfiles: ['', ''],
      }),
    ).toThrow();
  });

  it('defaults are valid settings', () => {
    for (const cpus of [1, 4, 16]) expect(AppSettingsSchema.parse(defaultSettings(cpus)).workers).toBeGreaterThanOrEqual(1);
  });
});
