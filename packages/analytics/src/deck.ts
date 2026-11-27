import { hypergeometricAtLeast, openingHandLandDistribution } from './stats.js';

/**
 * Descriptive deck analysis (spec 10.2) from card metadata exported by Forge. It counts and
 * summarizes; it never decides what is castable or legal in a game.
 */

export type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export const COLORS: Color[] = ['W', 'U', 'B', 'R', 'G'];

export interface DeckCardInfo {
  name: string;
  quantity: number;
  zone: 'main' | 'sideboard';
  /** False when the catalog has no metadata for the card (it is then left out of the analysis). */
  known: boolean;
  manaValue: number | null;
  manaCost: string | null;
  typeLine: string | null;
  isLand: boolean;
  isBasicLand: boolean;
  isCreature: boolean;
  mana: { produces: string; tapAbility: boolean; ritual: boolean; conditional: boolean } | null;
  roles: readonly string[];
  copyLimit?: string | null;
  setCodes?: readonly string[];
}

export interface ManaSourceLine {
  name: string;
  quantity: number;
  produces: string;
  /** The colors depend on other permanents or a choice (Fellwar Stone, Reflecting Pool). */
  conditional: boolean;
}

export interface DeckAnalysis {
  mainCount: number;
  sideboardCount: number;
  landCount: number;
  nonlandCount: number;
  creatureCount: number;
  unknownCards: string[];
  /** Nonland main-deck cards by mana value (index 7 = 7 or more). */
  curve: Array<{ manaValue: number; label: string; all: number; creatures: number }>;
  averageManaValue: number;
  types: Record<'Creature' | 'Instant' | 'Sorcery' | 'Enchantment' | 'Artifact' | 'Planeswalker' | 'Land', number>;
  /** Colored mana symbols in nonland main-deck costs (hybrid and Phyrexian symbols count half to each color). */
  pips: Record<Color, number>;
  colorsUsed: Color[];
  sources: {
    /** Lands with a mana ability. */
    manaLands: number;
    /** Lands without one (Maze of Ith, Bazaar of Baghdad). */
    otherLands: ManaSourceLine[];
    rocks: ManaSourceLine[];
    creatures: ManaSourceLine[];
    rituals: ManaSourceLine[];
    /**
     * Copies that can produce each color (lands / repeatable nonland sources); "any" counts for every
     * color. Conditional sources are listed but not counted here.
     */
    byColor: Record<Color | 'C', { lands: number; nonlands: number }>;
  };
  earlyPlays: number;
  roles: Record<string, number>;
  openingHand: {
    /** P(exactly k lands) in the opening seven, k = 0..7. */
    lands: number[];
    /** P(at least two mana-producing lands) in the opening seven. */
    twoManaLands: number;
  };
}

/** Counts colored symbols in a Forge mana cost such as "{2}{U}{U}", "{W/U}" or "{B/P}". */
export function countPips(manaCost: string | null): Record<Color, number> {
  const pips: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  if (!manaCost) return pips;
  const tokens = manaCost.match(/\{([^}]+)\}/g)?.map((t) => t.slice(1, -1)) ?? manaCost.trim().split(/\s+/);
  for (const token of tokens) {
    const parts = token.toUpperCase().split('/');
    const colors = parts.filter((p): p is Color => (COLORS as string[]).includes(p));
    for (const c of colors) pips[c] += colors.length > 1 || parts.length > 1 ? 0.5 : 1;
  }
  return pips;
}

const TYPE_KEYS = ['Creature', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Planeswalker', 'Land'] as const;

export function analyzeDeck(cards: readonly DeckCardInfo[], options: { handSize?: number } = {}): DeckAnalysis {
  const main = cards.filter((c) => c.zone === 'main');
  const known = main.filter((c) => c.known);
  const q = (list: readonly DeckCardInfo[]) => list.reduce((n, c) => n + c.quantity, 0);
  const lands = known.filter((c) => c.isLand);
  const nonlands = known.filter((c) => !c.isLand);

  const curve = Array.from({ length: 8 }, (_, mv) => ({ manaValue: mv, label: mv === 7 ? '7+' : String(mv), all: 0, creatures: 0 }));
  let mvTotal = 0;
  for (const c of nonlands) {
    const mv = Math.max(0, Math.round(c.manaValue ?? 0));
    const bucket = curve[Math.min(7, mv)]!;
    bucket.all += c.quantity;
    if (c.isCreature) bucket.creatures += c.quantity;
    mvTotal += (c.manaValue ?? 0) * c.quantity;
  }

  const types = Object.fromEntries(TYPE_KEYS.map((t) => [t, 0])) as DeckAnalysis['types'];
  for (const c of known) {
    for (const t of TYPE_KEYS) {
      if (new RegExp(`\\b${t}\\b`).test(c.typeLine ?? '')) types[t] += c.quantity;
    }
  }

  const pips: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const c of nonlands) {
    const p = countPips(c.manaCost);
    for (const color of COLORS) pips[color] += p[color] * c.quantity;
  }

  const byColor = Object.fromEntries([...COLORS, 'C'].map((k) => [k, { lands: 0, nonlands: 0 }])) as DeckAnalysis['sources']['byColor'];
  const credit = (produces: string, quantity: number, key: 'lands' | 'nonlands') => {
    for (const k of [...COLORS, 'C'] as const) {
      if (produces === 'any' ? k !== 'C' : produces.includes(k)) byColor[k][key] += quantity;
    }
  };
  let manaLands = 0;
  const otherLands: ManaSourceLine[] = [];
  const rocks: ManaSourceLine[] = [];
  const creatures: ManaSourceLine[] = [];
  const rituals: ManaSourceLine[] = [];
  for (const c of known) {
    const produces = c.mana?.produces ?? '';
    const conditional = c.mana?.conditional ?? false;
    const line = { name: c.name, quantity: c.quantity, produces, conditional };
    if (c.isLand) {
      if (produces) {
        manaLands += c.quantity;
        if (!conditional) credit(produces, c.quantity, 'lands');
      } else {
        otherLands.push(line);
      }
    } else if (c.mana?.ritual) {
      rituals.push(line);
    } else if (c.mana?.tapAbility && produces) {
      (c.isCreature ? creatures : rocks).push(line);
      if (!conditional) credit(produces, c.quantity, 'nonlands');
    }
  }

  const roles: Record<string, number> = {};
  for (const c of known) for (const r of c.roles) roles[r] = (roles[r] ?? 0) + c.quantity;

  const deckSize = q(main);
  const handSize = options.handSize ?? 7;
  return {
    mainCount: deckSize,
    sideboardCount: q(cards.filter((c) => c.zone === 'sideboard')),
    landCount: q(lands),
    nonlandCount: q(nonlands),
    creatureCount: q(known.filter((c) => c.isCreature)),
    unknownCards: [...new Set(cards.filter((c) => !c.known).map((c) => c.name))],
    curve,
    averageManaValue: q(nonlands) > 0 ? mvTotal / q(nonlands) : Number.NaN,
    types,
    pips,
    colorsUsed: COLORS.filter((c) => pips[c] > 0),
    sources: { manaLands, otherLands, rocks, creatures, rituals, byColor },
    earlyPlays: q(nonlands.filter((c) => (c.manaValue ?? 99) <= 2)),
    roles,
    openingHand: {
      lands: deckSize >= handSize ? openingHandLandDistribution(deckSize, q(lands), handSize) : [],
      twoManaLands: deckSize >= handSize ? hypergeometricAtLeast(deckSize, manaLands, handSize, 2) : Number.NaN,
    },
  };
}

/** Line-by-line difference between two deck versions (main and sideboard separately). */
export interface DeckDiffLine {
  name: string;
  zone: 'main' | 'sideboard';
  before: number;
  after: number;
  delta: number;
}

export function diffDecks(
  before: ReadonlyArray<{ name: string; quantity: number; zone: 'main' | 'sideboard' }>,
  after: ReadonlyArray<{ name: string; quantity: number; zone: 'main' | 'sideboard' }>,
): DeckDiffLine[] {
  const key = (zone: string, name: string) => `${zone}\u0000${name.toLowerCase()}`;
  const tally = (list: typeof before) => {
    const m = new Map<string, { name: string; zone: 'main' | 'sideboard'; n: number }>();
    for (const e of list) {
      const k = key(e.zone, e.name);
      const cur = m.get(k) ?? { name: e.name, zone: e.zone, n: 0 };
      cur.n += e.quantity;
      m.set(k, cur);
    }
    return m;
  };
  const a = tally(before);
  const b = tally(after);
  const out: DeckDiffLine[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    const delta = (y?.n ?? 0) - (x?.n ?? 0);
    if (delta !== 0) out.push({ name: (y ?? x)!.name, zone: (y ?? x)!.zone, before: x?.n ?? 0, after: y?.n ?? 0, delta });
  }
  return out.sort((p, q) => (p.zone === q.zone ? q.delta - p.delta || p.name.localeCompare(q.name) : p.zone === 'main' ? -1 : 1));
}
