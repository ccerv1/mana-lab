import { describe, expect, it } from 'vitest';
import { parseDck, serializeDck, type DeckList } from '@mana-lab/domain';
import { applyToList, describeChanges } from '../src/main/optimizer-service.js';

// Labelled unit-test fixture: a hand-written deck list, not engine output.
const list: DeckList = {
  name: 'Fixture',
  main: [
    { name: 'Island', quantity: 18, setCode: 'LEA' },
    { name: 'Power Sink', quantity: 2, setCode: 'LEA' },
    { name: 'Power Sink', quantity: 2, setCode: 'LEB' },
    { name: 'Counterspell', quantity: 4 },
  ],
  sideboard: [
    { name: 'Spell Blast', quantity: 1, setCode: 'LEA', collectorNumber: '78' },
    { name: 'Spell Blast', quantity: 1, setCode: '2ED' },
    { name: 'Hydroblast', quantity: 2, setCode: 'ICE' },
  ],
};

describe('applying optimizer changes to a full deck list', () => {
  it('takes plain changes from the last lines and keeps the sideboard', () => {
    const next = applyToList(list, { remove: 'Power Sink', add: 'Mana Leak', copies: 3 });
    expect(next.main).toEqual([
      { name: 'Island', quantity: 18, setCode: 'LEA' },
      { name: 'Power Sink', quantity: 1, setCode: 'LEA' },
      { name: 'Counterspell', quantity: 4 },
      { name: 'Mana Leak', quantity: 3 },
    ]);
    expect(next.sideboard).toEqual(list.sideboard);
    expect(() => applyToList(list, { remove: 'Power Sink', add: 'Mana Leak', copies: 5 })).toThrow(/fewer than 5 Power Sink/);
  });

  it('moves copies with their printings between the main deck and the sideboard', () => {
    const next = applyToList(list, { remove: 'Power Sink', add: 'Spell Blast', copies: 2, fromSideboard: true });
    expect(next.main).toEqual([
      { name: 'Island', quantity: 18, setCode: 'LEA' },
      { name: 'Power Sink', quantity: 2, setCode: 'LEA' },
      { name: 'Counterspell', quantity: 4 },
      { name: 'Spell Blast', quantity: 1, setCode: '2ED' },
      { name: 'Spell Blast', quantity: 1, setCode: 'LEA', collectorNumber: '78' },
    ]);
    expect(next.sideboard).toEqual([
      { name: 'Hydroblast', quantity: 2, setCode: 'ICE' },
      { name: 'Power Sink', quantity: 2, setCode: 'LEB' },
    ]);
    // The deck's card pool is unchanged: 60 + 4 before and after.
    const total = (l: DeckList) => [...l.main, ...l.sideboard].reduce((n, e) => n + e.quantity, 0);
    expect(total(next)).toBe(total(list));
    // Moving the same copies back restores the original content.
    const back = applyToList(next, { remove: 'Spell Blast', add: 'Power Sink', copies: 2, fromSideboard: true });
    expect(parseDck(serializeDck(back)).main.reduce((n, e) => n + (e.name === 'Power Sink' ? e.quantity : 0), 0)).toBe(4);
    expect(() => applyToList(list, { remove: 'Power Sink', add: 'Hydroblast', copies: 3, fromSideboard: true })).toThrow(/sideboard has fewer than 3 Hydroblast/);
    expect(describeChanges([{ remove: 'Power Sink', add: 'Spell Blast', copies: 2, fromSideboard: true }])).toBe('−2 Power Sink, +2 Spell Blast (swapped with the sideboard)');
  });
});
