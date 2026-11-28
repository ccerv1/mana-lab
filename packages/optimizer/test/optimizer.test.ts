import { describe, expect, it } from 'vitest';
import {
  applySubstitution,
  BUDGET_PRESETS,
  budgetProblems,
  compareObjective,
  countOf,
  deckKey,
  evaluateObjective,
  generateSubstitutions,
  landCount,
  mergeRecords,
  plannedGames,
  seedOffset,
  type PoolCard,
  type SearchConstraints,
} from '../src/index.js';

// Labelled unit-test fixture: hand-written card metadata, not catalog or engine output.
const card = (name: string, p: Partial<PoolCard> = {}): PoolCard => ({
  name,
  manaValue: 1,
  colors: 'U',
  colorIdentity: 'U',
  isLand: false,
  isBasicLand: false,
  isCreature: false,
  produces: '',
  conditionalMana: false,
  tapAbility: false,
  roles: [],
  setCodes: ['LEA'],
  available: Infinity,
  ...p,
});
const island = card('Island', { manaValue: 0, colors: '', isLand: true, isBasicLand: true, produces: 'U', tapAbility: true });
const swamp = card('Swamp', { manaValue: 0, colors: '', colorIdentity: 'B', isLand: true, isBasicLand: true, produces: 'B', tapAbility: true });
const counterspell = card('Counterspell', { manaValue: 2, roles: ['countermagic'] });
const powerSink = card('Power Sink', { manaValue: 1, roles: ['countermagic', 'mana_denial'] });
const spellBlast = card('Spell Blast', { manaValue: 1, roles: ['countermagic'] });
const prodigal = card('Prodigal Sorcerer', { manaValue: 3, isCreature: true, roles: ['removal', 'threat'] });
const serendib = card('Serendib Efreet', { manaValue: 3, isCreature: true, roles: ['threat'] });
const darkRitual = card('Dark Ritual', { colors: 'B', colorIdentity: 'B', roles: ['mana_acceleration'] });
const unsummon = card('Unsummon', { roles: ['removal'] });

const all = [island, swamp, counterspell, powerSink, spellBlast, prodigal, serendib, darkRitual, unsummon];
const info = new Map(all.map((c) => [c.name, c]));
const deck = [
  { name: 'Island', quantity: 20 },
  { name: 'Counterspell', quantity: 4 },
  { name: 'Power Sink', quantity: 4 },
  { name: 'Prodigal Sorcerer', quantity: 4 },
  { name: 'Unsummon', quantity: 4 },
];
const constraints: SearchConstraints = {
  locked: [],
  excluded: [],
  minLands: 19,
  maxLands: 21,
  allowedColors: 'U',
  preferredSets: null,
  roleMatching: 'same_role',
};

describe('candidate generation', () => {
  it('applies one-copy substitutions and keys decks by content', () => {
    const next = applySubstitution(deck, { remove: 'Power Sink', add: 'Spell Blast' });
    expect(countOf(next, 'Power Sink')).toBe(3);
    expect(countOf(next, 'Spell Blast')).toBe(1);
    expect(deckKey(next)).not.toBe(deckKey(deck));
    expect(deckKey([...deck].reverse())).toBe(deckKey(deck));
    expect(landCount(deck, info)).toBe(20);
  });

  it('respects colors, roles, land bounds, locks and exclusions', () => {
    const r = generateSubstitutions({ deck, info, pool: all, constraints: { ...constraints, locked: ['Counterspell'], excluded: ['Serendib Efreet'] } });
    const subs = r.candidates.map((c) => `${c.substitution.remove} -> ${c.substitution.add}`);
    expect(subs).toContain('Power Sink -> Spell Blast'); // shares countermagic
    expect(subs).toContain('Prodigal Sorcerer -> Unsummon'); // shares removal
    expect(subs).toContain('Island -> Power Sink'); // land cut adds a spell the deck plays
    expect(subs).toContain('Power Sink -> Island'); // spell cut adds a land (20 -> 21)
    expect(subs.some((s) => s.startsWith('Counterspell'))).toBe(false); // locked
    expect(subs.some((s) => s.endsWith('Serendib Efreet'))).toBe(false); // excluded
    expect(subs.some((s) => s.endsWith('Dark Ritual'))).toBe(false); // black is not allowed
    expect(subs.some((s) => s.endsWith('Swamp'))).toBe(false); // black identity
    expect(subs).not.toContain('Unsummon -> Spell Blast'); // no shared role
    expect(r.skipped.locked).toBe(1);
    expect(r.skipped.excluded).toBeGreaterThan(0);
    expect(r.skipped.colors).toBeGreaterThan(0);
    expect(r.removable).not.toContain('Counterspell');

    const tight = generateSubstitutions({ deck, info, pool: all, constraints: { ...constraints, minLands: 20, maxLands: 20 } });
    expect(tight.candidates.every((c) => landCount(c.main, info) === 20)).toBe(true);
    expect(tight.skipped.lands).toBeGreaterThan(0);
  });

  it('never adds more copies than the collection allows', () => {
    const owned = [{ ...spellBlast, available: 1 }, { ...counterspell, available: 4 }, { ...island, available: Infinity }];
    const r = generateSubstitutions({ deck, info, pool: owned, constraints });
    for (const c of r.candidates) {
      for (const p of owned) expect(countOf(c.main, p.name) <= Math.max(p.available, countOf(deck, p.name))).toBe(true);
    }
    expect(r.candidates.some((c) => c.substitution.add === 'Counterspell')).toBe(false); // 4 owned, 4 in deck
    expect(r.candidates.some((c) => c.substitution.add === 'Spell Blast')).toBe(true);
    expect(r.skipped.collection).toBeGreaterThan(0);
  });

  it('requires a mana source for a new color and keeps sources for colors in use', () => {
    const r = generateSubstitutions({ deck, info, pool: all, constraints: { ...constraints, allowedColors: 'UB', roleMatching: 'any' } });
    const subs = r.candidates.map((c) => `${c.substitution.remove} -> ${c.substitution.add}`);
    expect(subs.some((s) => s.endsWith('-> Dark Ritual'))).toBe(false); // no black source in the deck
    expect(r.skipped.mana).toBeGreaterThan(0);
    expect(subs).toContain('Island -> Swamp'); // still has Islands for blue
  });

  it('honours preferred sets (basic lands exempt) and other role modes', () => {
    const r = generateSubstitutions({ deck, info, pool: [{ ...spellBlast, setCodes: ['ICE'] }, island], constraints: { ...constraints, preferredSets: ['LEA'] } });
    expect(r.candidates.some((c) => c.substitution.add === 'Spell Blast')).toBe(false);
    expect(r.candidates.some((c) => c.substitution.add === 'Island')).toBe(true);
    const anyRole = generateSubstitutions({ deck, info, pool: all, constraints: { ...constraints, roleMatching: 'any' } });
    expect(anyRole.candidates.some((c) => c.substitution.remove === 'Unsummon' && c.substitution.add === 'Spell Blast')).toBe(true);
    const sameType = generateSubstitutions({ deck, info, pool: all, constraints: { ...constraints, roleMatching: 'same_type' } });
    expect(sameType.candidates.some((c) => c.substitution.remove === 'Prodigal Sorcerer' && c.substitution.add === 'Unsummon')).toBe(false);
    expect(sameType.candidates.some((c) => c.substitution.remove === 'Prodigal Sorcerer' && c.substitution.add === 'Serendib Efreet')).toBe(true);
  });

  it('tries cuts suggested by the observations first, interleaved across cards', () => {
    const signals = {
      Unsummon: { gamesDrawn: 80, gamesNotDrawn: 120, winRateWhenDrawn: 0.35, winRateWhenNotDrawn: 0.55, castConversion: 0.3, copiesDrawn: 90 },
      'Power Sink': { gamesDrawn: 80, gamesNotDrawn: 120, winRateWhenDrawn: 0.5, winRateWhenNotDrawn: 0.48, castConversion: 0.9, copiesDrawn: 90 },
    };
    const r = generateSubstitutions({ deck, info, pool: all, constraints, signals });
    expect(r.candidates[0]?.substitution.remove).toBe('Unsummon');
    const firstFour = new Set(r.candidates.slice(0, 4).map((c) => c.substitution.remove));
    expect(firstFour.size).toBe(4);
    expect(r.candidates[0]?.reasons[0]).toMatch(/Unsummon: drawn in 80 of 200 decisive games; 30% of drawn copies cast; won 35% when drawn vs 55% when not/);
    expect(new Set(r.candidates.map((c) => c.key)).size).toBe(r.candidates.length);
    const again = generateSubstitutions({ deck, info, pool: all, constraints, signals, exclude: new Set([r.candidates[0]!.key]) });
    expect(again.candidates.some((c) => c.key === r.candidates[0]!.key)).toBe(false);
  });

  it('swaps several copies of one card when allowed, within the same constraints', () => {
    const two = applySubstitution(deck, { remove: 'Power Sink', add: 'Spell Blast', copies: 2 });
    expect(countOf(two, 'Power Sink')).toBe(2);
    expect(countOf(two, 'Spell Blast')).toBe(2);
    expect(() => applySubstitution([{ name: 'Power Sink', quantity: 1 }], { remove: 'Power Sink', add: 'Spell Blast', copies: 2 })).toThrow(/fewer than 2/);
    // Split lines of one card (e.g. two printings) are cut from the last line first.
    const split = applySubstitution([{ name: 'Island', quantity: 1 }, { name: 'Island', quantity: 1 }, { name: 'Power Sink', quantity: 1 }], { remove: 'Island', add: 'Power Sink', copies: 2 });
    expect(split).toEqual([{ name: 'Power Sink', quantity: 3 }]);

    const single = generateSubstitutions({ deck, info, pool: all, constraints });
    expect(single.candidates.every((c) => c.substitution.copies === undefined)).toBe(true);

    const pool = [{ ...spellBlast, available: 3 }, island, counterspell, powerSink, prodigal, serendib, unsummon];
    const r = generateSubstitutions({ deck, info, pool, constraints: { ...constraints, maxCopies: 4 } });
    const of = (remove: string, add: string) => r.candidates.filter((c) => c.substitution.remove === remove && c.substitution.add === add).map((c) => c.substitution.copies ?? 1);
    expect(of('Power Sink', 'Spell Blast')).toEqual([1, 2, 3]); // only 3 Spell Blast available
    expect(of('Power Sink', 'Island')).toEqual([1]); // lands 20 -> 21 at most
    expect(of('Island', 'Power Sink')).toEqual([1]); // lands 20 -> 19 at least
    expect(of('Prodigal Sorcerer', 'Serendib Efreet')).toEqual([1, 2, 3, 4]);
    for (const c of r.candidates) {
      const n = c.substitution.copies ?? 1;
      expect(c.main).toEqual(applySubstitution(deck, c.substitution));
      expect(countOf(c.main, c.substitution.remove)).toBe(countOf(deck, c.substitution.remove) - n);
      if (n > 1) expect(c.reasons).toContain(`Swaps ${n} copies: ${c.substitution.remove} 4 → ${4 - n}.`);
    }
    expect(new Set(r.candidates.map((c) => c.key)).size).toBe(r.candidates.length);
    // One-copy swaps still lead: the first N candidates cover N different cuts with one copy each.
    const removable = new Set(r.candidates.map((c) => c.substitution.remove)).size;
    expect(r.candidates.slice(0, removable).every((c) => c.substitution.copies === undefined)).toBe(true);
    // Skipped counts describe the one-copy swaps only, so they match the single-copy search.
    expect(r.skipped).toEqual(generateSubstitutions({ deck, info, pool, constraints }).skipped);

    // A multi-copy land cut that leaves no source for a color in use is never proposed.
    const twoColor = [{ name: 'Island', quantity: 18 }, { name: 'Swamp', quantity: 2 }, { name: 'Dark Ritual', quantity: 4 }, { name: 'Counterspell', quantity: 4 }];
    const mana = generateSubstitutions({ deck: twoColor, info, pool: all, constraints: { ...constraints, allowedColors: 'UB', roleMatching: 'any', maxCopies: 2 } });
    expect(mana.candidates.some((c) => c.substitution.remove === 'Swamp' && c.substitution.add === 'Island' && c.substitution.copies === 2)).toBe(false);
    expect(mana.candidates.some((c) => c.substitution.remove === 'Swamp' && c.substitution.add === 'Island' && c.substitution.copies === undefined)).toBe(true);
  });

  it("counts the deck's own sideboard copies against the collection", () => {
    // 3 Spell Blast owned, 2 of them in this deck's sideboard: one more fits in the main deck.
    const owned = [{ ...spellBlast, available: 3 }, island];
    const sideboard = [{ name: 'Spell Blast', quantity: 2 }];
    const r = generateSubstitutions({ deck, sideboard, info, pool: owned, constraints: { ...constraints, maxCopies: 4 } });
    const blast = r.candidates.filter((c) => c.substitution.remove === 'Power Sink' && c.substitution.add === 'Spell Blast');
    expect(blast.map((c) => c.substitution.copies ?? 1)).toEqual([1]);
    expect(blast.every((c) => !c.substitution.fromSideboard)).toBe(true);
    const full = generateSubstitutions({ deck, sideboard: [{ name: 'Spell Blast', quantity: 3 }], info, pool: owned, constraints });
    expect(full.candidates.some((c) => c.substitution.add === 'Spell Blast')).toBe(false);
    expect(full.skipped.collection).toBeGreaterThan(0);
  });

  it('swaps sideboard cards into the main deck without further copies when allowed', () => {
    const sideboard = [{ name: 'Spell Blast', quantity: 2 }, { name: 'Serendib Efreet', quantity: 1 }];
    // Neither card has spare copies in the collection: only the sideboard copies can come in.
    const pool = [{ ...spellBlast, available: 0 }, { ...serendib, available: 0 }, island];
    const off = generateSubstitutions({ deck, sideboard, info, pool: pool.filter((p) => p.available > 0), constraints: { ...constraints, maxCopies: 4 } });
    expect(off.candidates.some((c) => c.substitution.add === 'Spell Blast' || c.substitution.add === 'Serendib Efreet')).toBe(false);

    const on = generateSubstitutions({ deck, sideboard, info, pool: pool.filter((p) => p.available > 0), constraints: { ...constraints, maxCopies: 4, useSideboard: true } });
    const of = (remove: string, add: string) => on.candidates.filter((c) => c.substitution.remove === remove && c.substitution.add === add);
    expect(of('Power Sink', 'Spell Blast').map((c) => [c.substitution.copies ?? 1, c.substitution.fromSideboard])).toEqual([
      [1, true],
      [2, true],
    ]); // at most the 2 in the sideboard
    expect(of('Prodigal Sorcerer', 'Serendib Efreet').map((c) => c.substitution.copies ?? 1)).toEqual([1]);
    const swap = of('Power Sink', 'Spell Blast')[0]!;
    expect(swap.reasons).toContain('Spell Blast comes in from the sideboard (2 there); Power Sink goes to the sideboard.');
    expect(countOf(swap.main, 'Spell Blast')).toBe(1);
    // A sideboard spell may replace a land even though the main deck does not play it yet.
    expect(on.candidates.some((c) => c.substitution.remove === 'Island' && c.substitution.add === 'Spell Blast' && c.substitution.fromSideboard)).toBe(true);
    // Cards that are not in the sideboard are unaffected.
    expect(on.candidates.filter((c) => !c.substitution.fromSideboard).map((c) => c.key).sort()).toEqual(off.candidates.map((c) => c.key).sort());
  });
});

describe('objective', () => {
  const spec = { mode: 'weighted' as const, weights: { a: 2, b: 1 }, minimumWinRate: null };
  it('weights opponents and ranks by score, then evidence', () => {
    const v = evaluateObjective(
      [
        { opponentId: 'a', wins: 60, decisive: 100 },
        { opponentId: 'b', wins: 30, decisive: 100 },
      ],
      spec,
    );
    expect(v.score).toBeCloseTo((2 * 0.6 + 0.3) / 3);
    const worst = evaluateObjective(v.perOpponent, { ...spec, mode: 'worst_case' });
    expect(worst.score).toBeCloseTo(0.3);
    const min = evaluateObjective(v.perOpponent, { ...spec, minimumWinRate: 0.4 });
    expect(min.meetsMinimum).toBe(false);
    const lower = evaluateObjective([{ opponentId: 'a', wins: 1, decisive: 3 }, { opponentId: 'b', wins: 1, decisive: 3 }], spec);
    const none = evaluateObjective([{ opponentId: 'a', wins: 0, decisive: 0 }, { opponentId: 'b', wins: 5, decisive: 9 }], spec);
    expect(Number.isNaN(none.score)).toBe(true);
    expect([none, lower, v].sort(compareObjective)).toEqual([v, lower, none]);
    expect([v, min].sort(compareObjective)[0]).toBe(v);
  });

  it('merges records per opponent', () => {
    expect(mergeRecords([{ opponentId: 'a', wins: 1, decisive: 2 }], [{ opponentId: 'a', wins: 3, decisive: 4 }, { opponentId: 'b', wins: 0, decisive: 1 }])).toEqual([
      { opponentId: 'a', wins: 4, decisive: 6 },
      { opponentId: 'b', wins: 0, decisive: 1 },
    ]);
  });
});

describe('budget', () => {
  it('counts games like the spec funnel and keeps phases on separate seeds', () => {
    expect(budgetProblems(BUDGET_PRESETS.thorough)).toEqual([]);
    // 100 x 50 + 25 x 200 + 5 x 1000 = 15,000 candidate games, plus the control's 1,250.
    expect(plannedGames(BUDGET_PRESETS.thorough, 1, 0, 1)).toMatchObject({ baseline: 500, perRound: 16_250, validation: 6000 });
    expect(plannedGames(BUDGET_PRESETS.quick, 2, 1, 2).validation).toBe(2 * 300 * 3);
    expect(budgetProblems({ baselineGames: 10, validationGames: 10, stages: [{ candidates: 2, games: 5 }, { candidates: 3, games: 5 }] })).toHaveLength(1);
    const offsets = [seedOffset({ kind: 'baseline' }), seedOffset({ kind: 'validation' })];
    for (let r = 0; r < 20; r++) for (let s = 0; s < 8; s++) offsets.push(seedOffset({ kind: 'stage', round: r, stage: s }));
    expect(new Set(offsets).size).toBe(offsets.length);
    expect(Math.max(...offsets)).toBeLessThan(1_000_000_000);
  });
});
