import type { CardSignal, DeckEntry, PoolCard, SearchConstraints, Substitution } from './types.js';

/**
 * Candidate generation (spec 13.3): every one-copy substitution that respects the user's
 * constraints, ordered so that a small budget still covers different cards.
 *
 * Ordering is a heuristic for which hypotheses to test first, never a verdict: cards whose draws
 * coincided with losses (or that were rarely cast) are tried as removals first, and replacements
 * that resemble the removed card come first. Simulation decides; Forge validates each deck.
 */

export interface GeneratedCandidate {
  /** Content key of the resulting main deck. */
  key: string;
  substitution: Substitution;
  main: DeckEntry[];
  /** Hypothesis priority (higher is tried first). */
  priority: number;
  /** Why this variant was proposed, from data only. */
  reasons: string[];
}

export interface SkippedCounts {
  locked: number;
  excluded: number;
  colors: number;
  mana: number;
  collection: number;
  sets: number;
  lands: number;
  role: number;
}

export interface GenerationResult {
  /** Ranked and interleaved across removed cards. */
  candidates: GeneratedCandidate[];
  /** Distinct cards that may be removed (not locked, metadata known). */
  removable: string[];
  /** Substitutions ruled out, by the first constraint they failed. */
  skipped: SkippedCounts;
}

export interface GenerationInput {
  /** Main deck of the deck being improved (the sideboard is never changed). */
  deck: readonly DeckEntry[];
  /** Metadata for the deck's cards and every pool card, keyed by name (any case). */
  info: ReadonlyMap<string, PoolCard>;
  /** Cards that may be added (already filtered to the collection when that setting is on). */
  pool: readonly PoolCard[];
  constraints: SearchConstraints;
  signals?: Readonly<Record<string, CardSignal>>;
  /** Content keys of decks already evaluated (e.g. an earlier round's deck); never proposed again. */
  exclude?: ReadonlySet<string>;
}

const COLOR_LETTERS = ['W', 'U', 'B', 'R', 'G'] as const;
const lower = (s: string) => s.toLowerCase();

export function deckKey(main: readonly DeckEntry[]): string {
  return [...main]
    .filter((e) => e.quantity > 0)
    .map((e) => `${e.quantity} ${lower(e.name)}`)
    .sort()
    .join('\n');
}

export function applySubstitution(main: readonly DeckEntry[], s: Substitution): DeckEntry[] {
  const out = main.map((e) => ({ ...e }));
  const r = out.find((e) => lower(e.name) === lower(s.remove));
  if (!r || r.quantity < 1) throw new Error(`${s.remove} is not in the deck`);
  r.quantity -= 1;
  const a = out.find((e) => lower(e.name) === lower(s.add));
  if (a) a.quantity += 1;
  else out.push({ name: s.add, quantity: 1 });
  return out.filter((e) => e.quantity > 0);
}

export function countOf(main: readonly DeckEntry[], name: string): number {
  return main.filter((e) => lower(e.name) === lower(name)).reduce((n, e) => n + e.quantity, 0);
}

function lookup(info: ReadonlyMap<string, PoolCard>, name: string): PoolCard | undefined {
  return info.get(name) ?? info.get(lower(name));
}

export function landCount(main: readonly DeckEntry[], info: ReadonlyMap<string, PoolCard>): number {
  return main.reduce((n, e) => n + (lookup(info, e.name)?.isLand ? e.quantity : 0), 0);
}

/** Colors (WUBRG) that some land or repeatable mana source in the deck can produce. */
export function sourceColors(main: readonly DeckEntry[], info: ReadonlyMap<string, PoolCard>): Set<string> {
  const out = new Set<string>();
  for (const e of main) {
    const c = lookup(info, e.name);
    if (!c || e.quantity < 1 || c.conditionalMana || !(c.isLand || c.tapAbility)) continue;
    if (c.produces === 'any') COLOR_LETTERS.forEach((x) => out.add(x));
    else for (const x of c.produces) if ((COLOR_LETTERS as readonly string[]).includes(x)) out.add(x);
  }
  return out;
}

/** Colors the deck's nonland cards need (from their colors). */
function neededColors(main: readonly DeckEntry[], info: ReadonlyMap<string, PoolCard>): Set<string> {
  const out = new Set<string>();
  for (const e of main) {
    const c = lookup(info, e.name);
    if (!c || c.isLand) continue;
    for (const x of c.colors) if ((COLOR_LETTERS as readonly string[]).includes(x)) out.add(x);
  }
  return out;
}

function within(colors: string, allowed: string): boolean {
  return [...colors].every((x) => !(COLOR_LETTERS as readonly string[]).includes(x) || allowed.includes(x));
}

/**
 * How strongly the observations suggest trying to cut a card: drawing it coincided with losing,
 * and (for spells) drawn copies were rarely cast. Shrunk toward 0 when few games support it.
 */
export function removalPriority(card: PoolCard, signal: CardSignal | undefined): number {
  if (!signal) return 0;
  const n = Math.min(signal.gamesDrawn, signal.gamesNotDrawn);
  const shrink = n / (n + 30);
  const gap = Number.isFinite(signal.winRateWhenDrawn) && Number.isFinite(signal.winRateWhenNotDrawn) ? signal.winRateWhenNotDrawn - signal.winRateWhenDrawn : 0;
  const unused = !card.isLand && Number.isFinite(signal.castConversion) ? (1 - Math.min(1, signal.castConversion)) * Math.min(1, signal.copiesDrawn / 20) * 0.3 : 0;
  return gap * shrink + unused;
}

/** How closely a replacement resembles the removed card (descriptive data only). */
export function affinity(removed: PoolCard, added: PoolCard, alreadyInDeck: boolean): { score: number; shared: string[] } {
  const shared = removed.roles.filter((r) => added.roles.includes(r));
  let score = Math.min(2, shared.length) * 0.15;
  if (removed.isLand === added.isLand && removed.isCreature === added.isCreature) score += 0.1;
  if (removed.manaValue !== null && added.manaValue !== null && !removed.isLand && !added.isLand) {
    score -= 0.03 * Math.abs(removed.manaValue - added.manaValue);
  }
  if (alreadyInDeck) score += 0.05;
  return { score, shared };
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function signalReason(card: PoolCard, s: CardSignal | undefined): string | null {
  if (!s || s.gamesDrawn + s.gamesNotDrawn === 0) return null;
  const games = s.gamesDrawn + s.gamesNotDrawn;
  const parts = [`${card.name}: drawn in ${s.gamesDrawn} of ${games} decisive games`];
  if (!card.isLand && Number.isFinite(s.castConversion)) parts.push(`${pct(s.castConversion)} of drawn copies cast`);
  if (Number.isFinite(s.winRateWhenDrawn) && Number.isFinite(s.winRateWhenNotDrawn)) {
    parts.push(`won ${pct(s.winRateWhenDrawn)} when drawn vs ${pct(s.winRateWhenNotDrawn)} when not (a correlation, not a cause)`);
  }
  return `${parts.join('; ')}.`;
}

/**
 * All one-copy substitutions allowed by the constraints, interleaved across removed cards so the
 * first N cover N different cuts. Each removed card's replacements are ordered by resemblance.
 */
export function generateSubstitutions(input: GenerationInput): GenerationResult {
  const { deck, info, pool, constraints: c, signals = {} } = input;
  const skipped: SkippedCounts = { locked: 0, excluded: 0, colors: 0, mana: 0, collection: 0, sets: 0, lands: 0, role: 0 };
  const locked = new Set(c.locked.map(lower));
  const excluded = new Set(c.excluded.map(lower));
  const preferred = c.preferredSets ? new Set(c.preferredSets.map((s) => s.toUpperCase())) : null;
  const lands = landCount(deck, info);
  const needed = neededColors(deck, info);

  const removable: PoolCard[] = [];
  for (const e of deck) {
    const card = lookup(info, e.name);
    if (!card || e.quantity < 1) continue;
    if (locked.has(lower(e.name))) {
      skipped.locked++;
      continue;
    }
    removable.push(card);
  }
  const signalOf = (name: string) => signals[name] ?? signals[lower(name)];
  removable.sort((a, b) => removalPriority(b, signalOf(b.name)) - removalPriority(a, signalOf(a.name)) || a.name.localeCompare(b.name));

  const groups: GeneratedCandidate[][] = [];
  for (const removed of removable) {
    const group: GeneratedCandidate[] = [];
    const rp = removalPriority(removed, signalOf(removed.name));
    for (const added of pool) {
      if (lower(added.name) === lower(removed.name)) continue;
      if (excluded.has(lower(added.name))) {
        skipped.excluded++;
        continue;
      }
      if (!within(added.colorIdentity, c.allowedColors)) {
        skipped.colors++;
        continue;
      }
      if (preferred && !added.isBasicLand && !added.setCodes.some((s) => preferred.has(s.toUpperCase()))) {
        skipped.sets++;
        continue;
      }
      const inDeck = countOf(deck, added.name);
      if (inDeck + 1 > added.available) {
        skipped.collection++;
        continue;
      }
      const newLands = lands - (removed.isLand ? 1 : 0) + (added.isLand ? 1 : 0);
      if (newLands !== lands && (newLands < c.minLands || newLands > c.maxLands)) {
        skipped.lands++;
        continue;
      }
      // Cutting a land for a spell only adds a copy of a spell the deck already plays (unless
      // anything goes); spell-for-spell follows the role setting.
      if (removed.isLand && !added.isLand && c.roleMatching !== 'any' && inDeck === 0) {
        skipped.role++;
        continue;
      }
      if (!removed.isLand && !added.isLand) {
        const shared = removed.roles.some((r) => added.roles.includes(r));
        const sameKind = removed.isCreature === added.isCreature;
        const ok = c.roleMatching === 'any' || (c.roleMatching === 'same_type' ? sameKind : removed.roles.length > 0 ? shared : sameKind);
        if (!ok) {
          skipped.role++;
          continue;
        }
      }
      const main = applySubstitution(deck, { remove: removed.name, add: added.name });
      const sources = sourceColors(main, info);
      const unmet = [...(added.isLand ? needed : new Set([...needed, ...added.colors]))].filter(
        (x) => (COLOR_LETTERS as readonly string[]).includes(x) && !sources.has(x),
      );
      if (unmet.length > 0) {
        skipped.mana++;
        continue;
      }
      const key = deckKey(main);
      if (input.exclude?.has(key)) continue;
      const aff = affinity(removed, added, inDeck > 0);
      const reasons: string[] = [];
      const why = signalReason(removed, signalOf(removed.name));
      if (why) reasons.push(why);
      if (aff.shared.length > 0) reasons.push(`${added.name} shares ${aff.shared.join(', ').replace(/_/g, ' ')} with ${removed.name}.`);
      if (removed.isLand !== added.isLand) reasons.push(`Lands ${lands} → ${newLands}.`);
      if (inDeck > 0) reasons.push(`${added.name} ${inDeck} → ${inDeck + 1} copies.`);
      group.push({ key, substitution: { remove: removed.name, add: added.name }, main, priority: rp + aff.score, reasons });
    }
    group.sort((a, b) => b.priority - a.priority || a.substitution.add.localeCompare(b.substitution.add));
    if (group.length > 0) groups.push(group);
  }

  // Round-robin over removed cards (already in priority order).
  const candidates: GeneratedCandidate[] = [];
  const seen = new Set<string>();
  for (let depth = 0; groups.some((g) => g.length > depth); depth++) {
    for (const g of groups) {
      const cand = g[depth];
      if (cand && !seen.has(cand.key)) {
        seen.add(cand.key);
        candidates.push(cand);
      }
    }
  }
  return { candidates, removable: removable.map((r) => r.name), skipped };
}
