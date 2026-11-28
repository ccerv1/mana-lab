import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { countCards, deckContentKey, DeckParseError, parseDck, parseEntry, parsePlainList, serializeDck } from '../src/index.js';

const decksDir = path.resolve(import.meta.dirname, '../../../resources/decks');

describe('parseEntry', () => {
  it('parses Forge card lines with printing', () => {
    expect(parseEntry('4 Psychic Venom|LEA')).toEqual({ quantity: 4, name: 'Psychic Venom', setCode: 'LEA' });
    expect(parseEntry('1 Island|LEA|288')).toEqual({ quantity: 1, name: 'Island', setCode: 'LEA', collectorNumber: '288' });
  });

  it('parses plain lines', () => {
    expect(parseEntry('4x Counterspell')).toEqual({ quantity: 4, name: 'Counterspell' });
  });

  it('rejects malformed lines', () => {
    expect(() => parseEntry('Counterspell')).toThrow(DeckParseError);
    expect(() => parseEntry('0 Counterspell')).toThrow(DeckParseError);
  });
});

describe('bundled decks', () => {
  const files = readdirSync(decksDir).filter((f) => f.endsWith('.dck'));

  it('includes the four example decks', () => {
    expect(files.sort()).toEqual(['azorius-control.dck', 'blue-tempo.dck', 'dark-dreams.dck', 'green-aggro.dck']);
  });

  for (const f of files) {
    it(`${f} parses to a 60-card main deck and round-trips`, () => {
      const deck = parseDck(readFileSync(path.join(decksDir, f), 'utf8'));
      expect(countCards(deck.main)).toBe(60);
      expect(deck.main.every((e) => e.setCode)).toBe(true);
      const again = parseDck(serializeDck(deck));
      expect(again).toEqual(deck);
    });
  }
});

describe('deckContentKey', () => {
  it('ignores line order and merges duplicate lines', () => {
    const a = parsePlainList('2 Island\n4 Counterspell\n2 Island', 'a');
    const b = parsePlainList('4 Counterspell\n4 Island', 'b');
    expect(deckContentKey(a)).toBe(deckContentKey(b));
  });

  it('distinguishes printings and zones', () => {
    const a = parseDck('[metadata]\nName=x\n[Main]\n4 Island|LEA\n[Sideboard]\n');
    const b = parseDck('[metadata]\nName=x\n[Main]\n4 Island|2ED\n[Sideboard]\n');
    const c = parseDck('[metadata]\nName=x\n[Main]\n[Sideboard]\n4 Island|LEA\n');
    expect(deckContentKey(a)).not.toBe(deckContentKey(b));
    expect(deckContentKey(a)).not.toBe(deckContentKey(c));
  });
});

describe('parsePlainList', () => {
  it('splits main and sideboard', () => {
    const d = parsePlainList('Deck\n4 Lightning Bolt\n20 Mountain\n\nSideboard\n2 Pyroblast', 'Burn');
    expect(countCards(d.main)).toBe(24);
    expect(d.sideboard).toEqual([{ quantity: 2, name: 'Pyroblast' }]);
  });
});
