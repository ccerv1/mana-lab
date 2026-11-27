import { analyzeDeck } from '@mana-lab/analytics';
import { parseDck } from '@mana-lab/domain';
import { describe, expect, it } from 'vitest';
import type { CardSummary } from '../src/shared/api.js';
import { deckInfo, draftKey, draftText, groupOf, linesFromVersion, type DraftLine } from '../src/renderer/src/lib/deck.js';

// Labelled unit-test fixture: hand-written card metadata, not engine output.
function summary(name: string, over: Partial<CardSummary>): CardSummary {
  return {
    id: name.toLowerCase(),
    name,
    manaCost: null,
    manaValue: 0,
    colors: '',
    typeLine: 'Instant',
    oracleText: null,
    power: null,
    toughness: null,
    isLand: false,
    owned: 0,
    required: 0,
    isBasicLand: false,
    isCreature: false,
    colorIdentity: '',
    mana: { produces: '', tapAbility: false, ritual: false, conditional: false },
    copyLimit: null,
    roles: [],
    setCodes: [],
    ...over,
  };
}

describe('deck editor drafts', () => {
  const lines: DraftLine[] = [
    { name: 'Counterspell', quantity: 4, zone: 'main', setCode: 'LEA', collectorNumber: '54' },
    { name: 'Island', quantity: 18, zone: 'main' },
    { name: 'Maze of Ith', quantity: 1, zone: 'main', setCode: 'DRK' },
    { name: 'Hydroblast', quantity: 2, zone: 'sideboard' },
    { name: 'Twiddle', quantity: 0, zone: 'main' },
  ];

  it('serializes to Forge .dck text, dropping empty lines and keeping printings', () => {
    const list = parseDck(draftText('Test', lines));
    expect(list.name).toBe('Test');
    expect(list.main).toEqual([
      { quantity: 4, name: 'Counterspell', setCode: 'LEA', collectorNumber: '54' },
      { quantity: 18, name: 'Island' },
      { quantity: 1, name: 'Maze of Ith', setCode: 'DRK' },
    ]);
    expect(list.sideboard).toEqual([{ quantity: 2, name: 'Hydroblast' }]);
  });

  it('detects changes independently of line order, and printing changes as changes', () => {
    expect(draftKey([...lines].reverse())).toBe(draftKey(lines));
    expect(draftKey(lines.map((l) => (l.name === 'Island' ? { ...l, quantity: 19 } : l)))).not.toBe(draftKey(lines));
    expect(draftKey(lines.map((l) => (l.name === 'Counterspell' ? { ...l, setCode: 'LEB', collectorNumber: '55' } : l)))).not.toBe(draftKey(lines));
  });

  it('round-trips stored version rows', () => {
    const rows = [
      { zone: 'main' as const, quantity: 4, name: 'Counterspell', setCode: 'LEA', collectorNumber: null, manaCost: '{U}{U}', manaValue: 2, typeLine: 'Instant', colors: 'U' },
    ];
    expect(linesFromVersion(rows)).toEqual([{ name: 'Counterspell', quantity: 4, zone: 'main', setCode: 'LEA' }]);
  });

  it('feeds catalog metadata to the analysis; unknown cards are reported, not guessed', () => {
    const lookup = {
      Counterspell: summary('Counterspell', { manaCost: '{U}{U}', manaValue: 2, colors: 'U', roles: ['countermagic'] }),
      Island: summary('Island', { typeLine: 'Basic Land - Island', isLand: true, isBasicLand: true, mana: { produces: 'U', tapAbility: true, ritual: false, conditional: false } }),
      'Maze of Ith': summary('Maze of Ith', { typeLine: 'Land', isLand: true }),
    };
    const a = analyzeDeck(deckInfo(lines, lookup));
    expect(a.mainCount).toBe(23);
    expect(a.landCount).toBe(19);
    expect(a.sources.manaLands).toBe(18);
    expect(a.sources.otherLands.map((l) => l.name)).toEqual(['Maze of Ith']);
    expect(a.pips.U).toBe(8);
    expect(a.unknownCards).toEqual(['Hydroblast']);
    expect(groupOf('Basic Land - Island', 'main')).toBe('Lands');
    expect(groupOf('Instant', 'sideboard')).toBe('Sideboard');
  });
});
