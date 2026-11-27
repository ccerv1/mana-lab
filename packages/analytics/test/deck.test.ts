import { describe, expect, it } from 'vitest';
import { analyzeDeck, checkDeckRules, countPips, DEFAULT_DECK_RULES, diffDecks, type DeckCardInfo } from '../src/index.js';

// Labelled synthetic metadata (shaped like the Forge catalog) for unit tests.
const c = (name: string, quantity: number, over: Partial<DeckCardInfo> = {}): DeckCardInfo => ({
  name,
  quantity,
  zone: 'main',
  known: true,
  manaValue: 1,
  manaCost: '{U}',
  typeLine: 'Instant',
  isLand: false,
  isBasicLand: false,
  isCreature: false,
  mana: { produces: '', tapAbility: false, ritual: false, conditional: false },
  roles: [],
  ...over,
});
const land = (name: string, quantity: number, produces: string, basic = false) =>
  c(name, quantity, { manaValue: 0, manaCost: null, typeLine: basic ? 'Basic Land - Island' : 'Land', isLand: true, isBasicLand: basic, mana: { produces, tapAbility: produces !== '', ritual: false, conditional: false } });

const deck: DeckCardInfo[] = [
  land('Island', 12, 'U', true),
  land('Swamp', 6, 'B', true),
  land('Underground Sea', 4, 'UB'),
  land('Maze of Ith', 1, ''),
  c('Counterspell', 4, { manaValue: 2, manaCost: '{U}{U}', roles: ['countermagic'] }),
  c('Dark Ritual', 2, { manaCost: '{B}', mana: { produces: 'B', tapAbility: false, ritual: true, conditional: false }, roles: ['mana_acceleration'] }),
  c('Sol Ring', 1, { manaCost: '{1}', typeLine: 'Artifact', mana: { produces: 'C', tapAbility: true, ritual: false, conditional: false } }),
  c('Fellwar Stone', 1, { manaValue: 2, manaCost: '{2}', typeLine: 'Artifact', mana: { produces: 'any', tapAbility: true, ritual: false, conditional: true } }),
  c('Sengir Vampire', 2, { manaValue: 5, manaCost: '{3}{B}{B}', typeLine: 'Creature - Vampire', isCreature: true, roles: ['threat'] }),
  c('Mahamoti Djinn', 1, { manaValue: 6, manaCost: '{4}{U}{U}', typeLine: 'Creature - Djinn', isCreature: true }),
  c('Nicol Bolas', 1, { manaValue: 8, manaCost: '{2}{U}{U}{B}{B}{R}{R}', typeLine: 'Legendary Creature - Elder Dragon', isCreature: true }),
  c('Kitchen Finks', 1, { manaValue: 3, manaCost: '{1}{G/W}{G/W}', typeLine: 'Creature - Ouphe', isCreature: true }),
  c('Mystery Card', 24, { known: false }),
  c('Pyroblast', 2, { zone: 'sideboard', manaCost: '{R}' }),
];

describe('countPips', () => {
  it('counts colored symbols, splitting hybrid and Phyrexian ones', () => {
    expect(countPips('{3}{B}{B}')).toEqual({ W: 0, U: 0, B: 2, R: 0, G: 0 });
    expect(countPips('{1}{G/W}{G/W}')).toEqual({ W: 1, U: 0, B: 0, R: 0, G: 1 });
    expect(countPips('{U/P}')).toEqual({ W: 0, U: 0.5, B: 0, R: 0, G: 0 });
    expect(countPips('{X}{R}')).toEqual({ W: 0, U: 0, B: 0, R: 1, G: 0 });
    expect(countPips(null)).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0 });
  });
});

describe('analyzeDeck', () => {
  const a = analyzeDeck(deck);

  it('counts the deck and leaves unknown cards out of the analysis', () => {
    expect(a.mainCount).toBe(60);
    expect(a.sideboardCount).toBe(2);
    expect(a.landCount).toBe(23);
    expect(a.unknownCards).toEqual(['Mystery Card']);
    expect(a.creatureCount).toBe(5);
    expect(a.types.Land).toBe(23);
    expect(a.types.Artifact).toBe(2);
  });

  it('builds the mana curve with a 7+ bucket', () => {
    expect(a.curve.map((b) => b.all)).toEqual([0, 3, 5, 1, 0, 2, 1, 1]);
    expect(a.curve.map((b) => b.creatures)).toEqual([0, 0, 0, 1, 0, 2, 1, 1]);
    expect(a.earlyPlays).toBe(8);
  });

  it('separates mana lands from lands without mana abilities, and rocks from rituals', () => {
    expect(a.sources.manaLands).toBe(22);
    expect(a.sources.otherLands).toEqual([{ name: 'Maze of Ith', quantity: 1, produces: '', conditional: false }]);
    expect(a.sources.rocks.map((r) => r.name)).toEqual(['Sol Ring', 'Fellwar Stone']);
    expect(a.sources.rituals.map((r) => r.name)).toEqual(['Dark Ritual']);
    // Fellwar Stone's colors depend on the opponent's lands: listed as a rock, not counted per color.
    expect(a.sources.byColor.U).toEqual({ lands: 16, nonlands: 0 });
    expect(a.sources.byColor.B).toEqual({ lands: 10, nonlands: 0 });
    expect(a.sources.byColor.C).toEqual({ lands: 0, nonlands: 1 });
    expect(a.sources.rocks.find((r) => r.name === 'Fellwar Stone')?.conditional).toBe(true);
  });

  it('reports colored requirements and roles', () => {
    expect(a.pips).toEqual({ W: 1, U: 12, B: 8, R: 2, G: 1 });
    expect(a.colorsUsed).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(a.roles).toEqual({ countermagic: 4, mana_acceleration: 2, threat: 2 });
  });

  it('gives opening-hand odds', () => {
    expect(a.openingHand.lands.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 10);
    expect(a.openingHand.twoManaLands).toBeGreaterThan(0.8);
  });
});

describe('checkDeckRules', () => {
  it('applies copy limits with Forge exceptions, bans and restrictions', () => {
    const list = [
      c('Counterspell', 5),
      c('Island', 30, { isBasicLand: true }),
      c('Relentless Rats', 10, { copyLimit: 'any' }),
      c('Black Lotus', 2),
      c('Chaos Orb', 1),
      c('Pyroblast', 16, { zone: 'sideboard' }),
    ];
    const problems = checkDeckRules(list, { ...DEFAULT_DECK_RULES, restricted: ['Black Lotus'], banned: ['chaos orb'] });
    // 48 main-deck cards, 5 Counterspell, 16 Pyroblast in the sideboard, a restricted and a banned card
    expect(problems.map((p) => p.kind).sort()).toEqual(['banned', 'copies', 'copies', 'deck_size', 'restricted', 'sideboard_size']);
    expect(problems.find((p) => p.card === 'Counterspell')?.message).toBe('5 copies of Counterspell; at most 4 allowed.');
  });

  it('checks deck size and allowed sets', () => {
    const list = [c('Counterspell', 4, { setCodes: ['LEA', '3ED'] }), c('Brainstorm', 4, { setCodes: ['ICE'] })];
    const problems = checkDeckRules(list, { ...DEFAULT_DECK_RULES, allowedSets: ['LEA', 'LEB', '2ED', '3ED', 'ARN', 'ATQ', 'LEG', 'DRK', 'FEM'] });
    expect(problems.map((p) => p.kind)).toEqual(['deck_size', 'set']);
  });
});

describe('diffDecks', () => {
  it('lists changed lines per zone', () => {
    const v1 = [
      { name: 'Island', quantity: 22, zone: 'main' as const },
      { name: 'Twiddle', quantity: 1, zone: 'main' as const },
    ];
    const v2 = [
      { name: 'Island', quantity: 23, zone: 'main' as const },
      { name: 'Flood', quantity: 1, zone: 'sideboard' as const },
    ];
    expect(diffDecks(v1, v2)).toEqual([
      { name: 'Island', zone: 'main', before: 22, after: 23, delta: 1 },
      { name: 'Twiddle', zone: 'main', before: 1, after: 0, delta: -1 },
      { name: 'Flood', zone: 'sideboard', before: 0, after: 1, delta: 1 },
    ]);
  });
});
