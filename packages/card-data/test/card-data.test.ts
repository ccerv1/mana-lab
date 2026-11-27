import { describe, expect, it } from 'vitest';
import type { CatalogCard } from '@mana-lab/domain';
import {
  classifyRoles,
  collectionCsv,
  effectiveRoles,
  imageCachePath,
  parseCollection,
  parseCollectionCsv,
  parseCollectionText,
  parseCsv,
  scryfallImageUrl,
} from '../src/index.js';

const card = (over: Partial<CatalogCard>): CatalogCard => ({
  name: 'x',
  layout: 'normal',
  manaCost: null,
  manaValue: 0,
  colors: '',
  colorIdentity: '',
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
  printings: [],
  ...over,
});

describe('classifyRoles (Forge script data)', () => {
  it('tags counters, removal and draw from ability types', () => {
    expect(classifyRoles(card({ apis: ['Counter'] }))).toEqual(['countermagic']);
    expect(classifyRoles(card({ apis: ['ChangeZone', 'ChangeZone:Battlefield>Exile', 'GainLife'] }))).toContain('removal');
    expect(classifyRoles(card({ apis: ['ChangeZone', 'ChangeZone:Library>Hand'] }))).toEqual(['card_selection']);
    expect(classifyRoles(card({ apis: ['Draw'] }))).toEqual(['card_draw']);
  });

  it('separates mana acceleration from lands and spots rituals', () => {
    const rock = card({ typeLine: 'Artifact', apis: ['Mana'], mana: { produces: 'C', tapAbility: true, ritual: false, conditional: false } });
    const land = card({ typeLine: 'Land', isLand: true, mana: { produces: 'U', tapAbility: true, ritual: false, conditional: false } });
    const ritual = card({ apis: ['Mana'], mana: { produces: 'B', tapAbility: false, ritual: true, conditional: false } });
    expect(classifyRoles(rock)).toContain('mana_acceleration');
    expect(classifyRoles(land)).not.toContain('mana_acceleration');
    expect(classifyRoles(ritual)).toContain('mana_acceleration');
  });

  it('marks big creatures as threats and finishers', () => {
    expect(classifyRoles(card({ typeLine: 'Creature - Angel', isCreature: true, power: '4', manaValue: 5 }))).toEqual(['threat']);
    expect(classifyRoles(card({ typeLine: 'Creature - Djinn', isCreature: true, power: '6', manaValue: 6 }))).toEqual(['finisher', 'threat']);
  });

  it('applies user overrides on top of rules and curated tags', () => {
    expect(effectiveRoles(['removal'], ['threat'], [{ role: 'removal', present: false }, { role: 'combo_piece', present: true }])).toEqual(['threat', 'combo_piece']);
  });
});

describe('collection import', () => {
  it('parses quoted CSV cells', () => {
    expect(parseCsv('a,"b,c","say ""hi"""\n1,2,3\n')).toEqual([
      ['a', 'b,c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });

  it('reads common CSV headers', () => {
    const r = parseCollectionCsv('Count,Name,Edition,Card Number,Condition,Binder\n4,Lightning Bolt,lea,161,NM,Red box\n2,"Lim-Dûl\'s Vault",ALL,,LP,\nx,Bad,LEA,,,\n');
    expect(r.rows).toEqual([
      { line: 2, quantity: 4, name: 'Lightning Bolt', setCode: 'LEA', collectorNumber: '161', condition: 'NM', location: 'Red box' },
      { line: 3, quantity: 2, name: "Lim-Dûl's Vault", setCode: 'ALL', condition: 'LP' },
    ]);
    expect(r.errors).toEqual([{ line: 4, message: 'invalid quantity "x"' }]);
  });

  it('reads plain text with optional printings', () => {
    const r = parseCollectionText('4 Counterspell\n2x Island|LEA|288\n1 Sol Ring (LEA) 270\n\nnonsense line');
    expect(r.rows.map((x) => [x.quantity, x.name, x.setCode, x.collectorNumber])).toEqual([
      [4, 'Counterspell', undefined, undefined],
      [2, 'Island', 'LEA', '288'],
      [1, 'Sol Ring', 'LEA', '270'],
    ]);
    expect(r.errors).toHaveLength(1);
  });

  it('detects the format and round-trips its own CSV', () => {
    const csv = collectionCsv([
      { quantity: 3, name: 'Psychic Venom', setCode: 'LEA', setName: 'Limited Edition Alpha', collectorNumber: '70', rarity: 'Common', condition: 'Played', location: 'Binder, page 2', notes: null },
      { quantity: 1, name: 'Island', setCode: '*', setName: null, collectorNumber: null, rarity: null, condition: null, location: null, notes: null },
    ]);
    const back = parseCollection(csv, 'collection.csv');
    expect(back.format).toBe('csv');
    expect(back.rows[0]).toMatchObject({ quantity: 3, name: 'Psychic Venom', setCode: 'LEA', collectorNumber: '70', location: 'Binder, page 2' });
    expect(back.rows[1]).toMatchObject({ quantity: 1, name: 'Island' });
    expect(back.rows[1]?.setCode).toBeUndefined();
    expect(parseCollection('4 Counterspell').format).toBe('text');
  });
});

describe('scryfall', () => {
  it('builds image URLs and cache paths', () => {
    expect(scryfallImageUrl({ name: 'Black Lotus', scryfallSet: 'LEA', collectorNumber: '232' })).toBe(
      'https://api.scryfall.com/cards/lea/232?format=image&version=normal',
    );
    expect(scryfallImageUrl({ name: "Lim-Dûl's Vault", scryfallSet: 'all' })).toContain('cards/named?exact=Lim-D%C3%BBl%27s+Vault');
    expect(imageCachePath({ name: 'Black Lotus', scryfallSet: 'lea', collectorNumber: '232' })).toBe('normal/lea/232.jpg');
  });
});
