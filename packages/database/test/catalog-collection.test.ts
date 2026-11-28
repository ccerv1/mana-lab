import { describe, expect, it } from 'vitest';
import { parseCollectionText } from '@mana-lab/card-data';
import { parseDck, parsePlainList, type CatalogCard } from '@mana-lab/domain';
import { ftsQuery, openStore } from '../src/index.js';

// Labelled synthetic catalog entries shaped like Forge's cards.catalog output (not engine data).
function card(name: string, over: Partial<CatalogCard> = {}): CatalogCard {
  return {
    name,
    layout: 'normal',
    manaCost: '{U}',
    manaValue: 1,
    colors: 'U',
    colorIdentity: 'U',
    typeLine: 'Instant',
    oracleText: '',
    power: null,
    toughness: null,
    isLand: false,
    isBasicLand: false,
    isCreature: false,
    faces: [],
    apis: [],
    keywords: [],
    mana: { produces: '', tapAbility: false, ritual: false, conditional: false },
    printings: [{ setCode: 'LEA', collectorNumber: '1', rarity: 'Common', artist: 'A' }],
    ...over,
  };
}

const CATALOG: CatalogCard[] = [
  card('Counterspell', { manaCost: '{U}{U}', manaValue: 2, oracleText: 'Counter target spell.', apis: ['Counter'], printings: [
    { setCode: 'LEA', collectorNumber: '54', rarity: 'Uncommon', artist: 'Mark Poole' },
    { setCode: '3ED', collectorNumber: '55', rarity: 'Uncommon', artist: 'Mark Poole' },
  ] }),
  card('Lightning Bolt', { manaCost: '{R}', colors: 'R', colorIdentity: 'R', oracleText: 'Lightning Bolt deals 3 damage to any target.', apis: ['DealDamage'] }),
  card('Island', { manaCost: null, manaValue: 0, colors: '', colorIdentity: 'U', typeLine: 'Basic Land - Island', isLand: true, isBasicLand: true, copyLimit: 'any', mana: { produces: 'U', tapAbility: true, ritual: false, conditional: false } }),
  card('Sol Ring', { manaCost: '{1}', colors: '', colorIdentity: '', typeLine: 'Artifact', apis: ['Mana'], mana: { produces: 'C', tapAbility: true, ritual: false, conditional: false } }),
  card("Lim-Dûl's Vault", { manaCost: '{U}{B}', manaValue: 2, colors: 'UB', colorIdentity: 'UB' }),
  card('Prodigal Sorcerer', { manaCost: '{2}{U}', manaValue: 3, typeLine: 'Creature - Human Wizard', isCreature: true, power: '1', toughness: '1', apis: ['DealDamage'] }),
];

function setup() {
  const s = openStore(':memory:');
  s.catalog.beginImport();
  s.catalog.importSets([
    { code: 'LEA', name: 'Limited Edition Alpha', releaseDate: '1993-08-05', type: 'core', scryfallCode: 'lea' },
    { code: '3ED', name: 'Revised Edition', releaseDate: '1994-04-11', type: 'core', scryfallCode: '3ed' },
  ]);
  s.catalog.importPage(CATALOG);
  s.catalog.finishImport({ engineCommit: 'c0ffee', engineVersion: '2.0.16' });
  return s;
}

describe('catalog', () => {
  it('records the build and supports diacritics-insensitive name search', () => {
    const s = setup();
    expect(s.catalog.status()).toMatchObject({ ready: true, cards: 6, printings: 7, engineCommit: 'c0ffee' });
    expect(s.catalog.search({ text: 'lim dul' }).rows.map((r) => r.name)).toEqual(["Lim-Dûl's Vault"]);
    expect(s.catalog.search({ text: 'counter' }).rows.map((r) => r.name)).toEqual(['Counterspell']);
    expect(s.catalog.search({ text: 'damage', textIn: 'all' }).rows.map((r) => r.name)).toEqual(['Lightning Bolt']);
    expect(ftsQuery('  ')).toBeNull();
  });

  it('filters by color, type, set, mana value and role', () => {
    const s = setup();
    const names = (q: Parameters<typeof s.catalog.search>[0]) => s.catalog.search(q).rows.map((r) => r.name);
    expect(names({ colors: ['U'], colorMode: 'subset' })).toEqual(['Counterspell', 'Prodigal Sorcerer']);
    expect(names({ colors: ['U', 'B'], colorMode: 'exact' })).toEqual(["Lim-Dûl's Vault"]);
    expect(names({ colors: ['C'], colorMode: 'subset' })).toEqual(['Island', 'Sol Ring']);
    expect(names({ type: 'Creature' })).toEqual(['Prodigal Sorcerer']);
    expect(names({ type: 'Land' })).toEqual(['Island']);
    expect(names({ setCode: '3ED' })).toEqual(['Counterspell']);
    expect(names({ manaValue: { min: 2, max: 2 } })).toEqual(['Counterspell', "Lim-Dûl's Vault"]);
    expect(names({ role: 'countermagic' })).toEqual(['Counterspell']);
    expect(names({ role: 'mana_acceleration' })).toEqual(['Sol Ring']);
  });

  it('returns card detail with printings in release order and role overrides', () => {
    const s = setup();
    const d = s.catalog.card('counterspell')!;
    expect(d.printings.map((p) => p.setCode)).toEqual(['LEA', '3ED']);
    expect(d.roles).toEqual(['countermagic']);
    s.catalog.setRoleOverride('Counterspell', 'mana_denial', true);
    s.catalog.setRoleOverride('Counterspell', 'countermagic', false);
    expect(s.catalog.card('Counterspell')!.roles).toEqual(['mana_denial']);
    s.catalog.setRoleOverride('Counterspell', 'countermagic', null);
    expect(s.catalog.card('Counterspell')!.roles).toEqual(['countermagic', 'mana_denial']);
    expect(s.catalog.lookup(['Island', 'Nope']).Island).toMatchObject({ isBasicLand: true, copyLimit: 'any', mana: { produces: 'U' } });
    expect(s.catalog.lookup(['Nope']).Nope).toBeUndefined();
  });
});

describe('collection', () => {
  it('resolves printings, merges entries and edits quantities', () => {
    const s = setup();
    const p = s.collection.resolvePrinting('Counterspell', 'lea');
    expect(p).toMatchObject({ printingId: 'counterspell|LEA|54' });
    expect(s.collection.resolvePrinting('Counterspell', 'LEB')).toEqual({ error: 'Counterspell has no printing LEB' });
    expect(s.collection.resolvePrinting('Black Lotus')).toEqual({ error: 'unknown card "Black Lotus"' });
    const any = s.collection.resolvePrinting('Island');
    expect(any).toMatchObject({ printingId: 'island|*|' });

    const id = s.collection.add({ printingId: 'counterspell|LEA|54', quantity: 2, location: 'Binder' });
    expect(s.collection.add({ printingId: 'counterspell|LEA|54', quantity: 1, location: 'Binder' })).toBe(id);
    s.collection.add({ printingId: 'counterspell|3ED|55', quantity: 1, location: 'Box' });
    expect(s.collection.entries().rows.map((r) => [r.setCode, r.quantity, r.location])).toEqual([
      ['LEA', 3, 'Binder'],
      ['3ED', 1, 'Box'],
    ]);
    expect(s.catalog.card('Counterspell')!.owned).toBe(4);
    s.collection.update(id, { quantity: 0 });
    expect(s.collection.summary()).toMatchObject({ entries: 1, totalCards: 1, uniqueCards: 1, sets: 1, locations: ['Box'] });
    expect(() => s.collection.add({ printingId: 'counterspell|LEA|54', quantity: 0 })).toThrow();
  });

  it('imports text rows and reports what it cannot resolve', () => {
    const s = setup();
    const parsed = parseCollectionText('3 Counterspell|LEA\n20 Island\n1 Black Lotus\n1 Sol Ring (LEB) 1');
    const out = s.collection.importRows(parsed.rows, { location: 'Shoebox' });
    expect(out).toMatchObject({ added: 23, cards: 2 });
    expect(out.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(s.collection.exportRows().map((r) => [r.quantity, r.name, r.setCode, r.location])).toEqual([
      [3, 'Counterspell', 'LEA', 'Shoebox'],
      [20, 'Island', '*', 'Shoebox'],
    ]);
  });

  it('flags cards needed by several decks beyond the copies owned', () => {
    const s = setup();
    // own 3 Counterspell; Blue needs 2 and Grixis needs 2 -> 4 > 3 => conflict
    s.collection.importRows(parseCollectionText('3 Counterspell|LEA\n30 Island').rows);
    const blue = s.decks.create(parsePlainList('2 Counterspell\n20 Island', 'Blue'));
    s.decks.create(parsePlainList('2 Counterspell\n4 Lightning Bolt\n12 Island', 'Grixis'));
    const conflicts = s.collection.conflicts();
    expect(conflicts.map((c) => [c.name, c.owned, c.required])).toEqual([
      ['Counterspell', 3, 4],
      ['Island', 30, 32],
    ]);
    expect(conflicts[0]?.decks.map((d) => d.deckName)).toEqual(['Blue', 'Grixis']);
    const avail = s.collection.deckAvailability(blue.version.id);
    expect(avail.find((l) => l.name === 'Counterspell')).toMatchObject({ needed: 2, owned: 3, neededElsewhere: 2, missing: 0, sharedConflict: true });
    // Lightning Bolt is not owned at all: missing for Grixis, but not an allocation conflict.
    expect(conflicts.find((c) => c.name === 'Lightning Bolt')).toBeUndefined();
    // Archiving a deck releases its allocation.
    s.decks.setArchived(s.decks.list().find((d) => d.name === 'Grixis')!.id, true);
    expect(s.collection.conflicts()).toEqual([]);
    expect(s.catalog.search({ ownership: 'available' }).rows.map((r) => r.name)).toEqual(['Counterspell', 'Island']);
    expect(parseDck(blue.version.dckText).main).toHaveLength(2);
  });

  it('checks an unsaved draft against the collection, leaving out the deck being edited', () => {
    const s = setup();
    s.collection.importRows(parseCollectionText('3 Counterspell|LEA').rows);
    const blue = s.decks.create(parsePlainList('2 Counterspell\n20 Island', 'Blue'));
    s.decks.create(parsePlainList('1 Counterspell\n20 Island', 'Mono U'));
    // Blue's draft goes up to 3 Counterspell: owned 3 covers it alone, but Mono U also needs 1.
    const draft = s.collection.availability(
      [
        { name: 'Counterspell', quantity: 2 },
        { name: 'counterspell', quantity: 1 },
        { name: 'Lightning Bolt', quantity: 4 },
      ],
      blue.deck.id,
    );
    expect(draft.map((l) => [l.name, l.needed, l.owned, l.neededElsewhere, l.missing, l.sharedConflict])).toEqual([
      ['Counterspell', 3, 3, 1, 0, true],
      ['Lightning Bolt', 4, 0, 0, 4, false],
    ]);
    // A brand-new deck (no id yet) counts every saved deck as "elsewhere".
    expect(s.collection.availability([{ name: 'Counterspell', quantity: 1 }], null)[0]).toMatchObject({ neededElsewhere: 3, sharedConflict: true });
  });

  it('lists the printings to download for offline use (active decks and the collection)', () => {
    const s = setup();
    s.collection.importRows(parseCollectionText('3 Counterspell|LEA\n1 Sol Ring').rows);
    s.decks.create(parsePlainList('2 Lightning Bolt\n20 Island', 'Red'));
    const archived = s.decks.create(parsePlainList("4 Lim-Dûl's Vault", 'Old'));
    s.decks.setArchived(archived.deck.id, true);
    expect(s.collection.imagePrintings()).toEqual([
      { name: 'Counterspell', scryfallSet: 'lea', collectorNumber: '54' },
      { name: 'Island', scryfallSet: null, collectorNumber: null },
      { name: 'Lightning Bolt', scryfallSet: null, collectorNumber: null },
      { name: 'Sol Ring', scryfallSet: null, collectorNumber: null },
    ]);
  });

  it('moves and re-grades entries in bulk (merging duplicates), summarizes locations, and undoes removals', () => {
    const s = setup();
    s.collection.importRows(parseCollectionText('3 Counterspell|LEA\n2 Counterspell|3ED\n20 Island').rows, { location: 'Shoebox' });
    s.collection.importRows(parseCollectionText('1 Counterspell|LEA').rows, { location: 'Binder' });
    const rows = () => s.collection.entries().rows;
    const shoeboxLea = rows().find((e) => e.location === 'Shoebox' && e.setCode === 'LEA')!;
    const shoebox3ed = rows().find((e) => e.location === 'Shoebox' && e.setCode === '3ED')!;
    expect(s.collection.locationSummary()).toEqual([
      { location: 'Binder', entries: 1, cards: 1 },
      { location: 'Shoebox', entries: 3, cards: 25 },
    ]);

    // Moving the LEA Counterspells into the Binder merges them with the one already there.
    expect(s.collection.updateMany([shoeboxLea.id, shoebox3ed.id], { location: 'Binder' })).toBe(2);
    const binder = rows().filter((e) => e.location === 'Binder');
    expect(binder.map((e) => [e.setCode, e.quantity]).sort()).toEqual([['3ED', 2], ['LEA', 4]]);
    s.collection.updateMany([binder[0]!.id], { condition: 'NM' });
    expect(rows().find((e) => e.id === binder[0]!.id)?.condition).toBe('NM');

    // Remove two entries, then undo: they come back unchanged.
    const before = rows();
    const removed = s.collection.removeMany(binder.map((e) => e.id));
    expect(removed).toHaveLength(2);
    expect(rows()).toHaveLength(before.length - 2);
    s.collection.restore(removed);
    expect(rows().map((e) => [e.id, e.quantity, e.location, e.condition]).sort()).toEqual(before.map((e) => [e.id, e.quantity, e.location, e.condition]).sort());
    expect(s.collection.removeMany(['no-such-id'])).toEqual([]);
  });
});
