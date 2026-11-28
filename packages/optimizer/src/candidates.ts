import type { CardSignal, DeckEntry, PoolCard, SearchConstraints, Substitution } from './types.js';

/**
 * Candidate generation (spec 13.3): every substitution that respects the user's constraints (one
 * copy, or up to `maxCopies` copies of one card for as many of another), ordered so that a small
 * budget still covers different cards.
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
  /** Main deck of the deck being improved. */
  deck: readonly DeckEntry[];
  /**
   * The deck's sideboard. Its copies count as used by this deck when checking the collection, and
   * with `useSideboard` its cards may be swapped into the main deck.
   */
  sideboard?: readonly DeckEntry[];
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

/** Copies a substitution swaps (1 when not stated). */
export function copiesOf(s: Substitution): number {
  return s.copies ?? 1;
}

export function applySubstitution(main: readonly DeckEntry[], s: Substitution): DeckEntry[] {
  const n = copiesOf(s);
  const out = main.map((e) => ({ ...e }));
  if (countOf(out, s.remove) < n) throw new Error(`The deck has fewer than ${n} ${s.remove}`);
  let left = n;
  for (let i = out.length - 1; i >= 0 && left > 0; i--) {
    const e = out[i]!;
    if (lower(e.name) !== lower(s.remove)) continue;
    const take = Math.min(e.quantity, left);
    e.quantity -= take;
    left -= take;
  }
  const a = out.find((e) => lower(e.name) === lower(s.add));
  if (a) a.quantity += n;
  else out.push({ name: s.add, quantity: n });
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
 * All substitutions allowed by the constraints, interleaved across removed cards so the first N
 * cover N different cuts. Each removed card's replacements are ordered by resemblance; swapping
 * more copies of the same pair ranks slightly after the one-copy swap. Skipped counts describe the
 * one-copy swaps (a pair ruled out for one copy is ruled out for more).
 */
export function generateSubstitutions(input: GenerationInput): GenerationResult {
  const { deck, info, constraints: c, signals = {} } = input;
  const sideboard = input.sideboard ?? [];
  // Sideboard cards may come in even when the collection has no further copies of them.
  const pool = [...input.pool];
  if (c.useSideboard) {
    for (const e of sideboard) {
      const card = lookup(info, e.name);
      if (card && e.quantity > 0 && !pool.some((p) => lower(p.name) === lower(card.name))) pool.push(card);
    }
  }
  const skipped: SkippedCounts = { locked: 0, excluded: 0, colors: 0, mana: 0, collection: 0, sets: 0, lands: 0, role: 0 };
  const locked = new Set(c.locked.map(lower));
  const excluded = new Set(c.excluded.map(lower));
  const preferred = c.preferredSets ? new Set(c.preferredSets.map((s) => s.toUpperCase())) : null;
  const lands = landCount(deck, info);
  const needed = neededColors(deck, info);
  const maxCopies = Math.max(1, Math.min(4, Math.floor(c.maxCopies ?? 1)));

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
      const inSide = countOf(sideboard, added.name);
      // With sideboard swaps on, a card in the sideboard always comes from there (no new copies).
      const fromSide = !!c.useSideboard && inSide > 0;
      if (!fromSide && inDeck + inSide + 1 > added.available) {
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
      if (removed.isLand && !added.isLand && c.roleMatching !== 'any' && inDeck === 0 && !fromSide) {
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
      const aff = affinity(removed, added, inDeck > 0 || fromSide);
      const have = countOf(deck, removed.name);
      const needs = added.isLand ? needed : new Set([...needed, ...added.colors]);
      for (let n = 1; n <= Math.min(maxCopies, have); n++) {
        // n = 1 passed the collection and land checks above; larger swaps stop at the first failure.
        const landsAfter = lands - (removed.isLand ? n : 0) + (added.isLand ? n : 0);
        if (fromSide ? n > inSide : inDeck + inSide + n > added.available) break;
        if (landsAfter !== lands && (landsAfter < c.minLands || landsAfter > c.maxLands)) break;
        const substitution: Substitution = { remove: removed.name, add: added.name, ...(n > 1 ? { copies: n } : {}), ...(fromSide ? { fromSideboard: true } : {}) };
        const main = applySubstitution(deck, substitution);
        const sources = sourceColors(main, info);
        const unmet = [...needs].filter((x) => (COLOR_LETTERS as readonly string[]).includes(x) && !sources.has(x));
        if (unmet.length > 0) {
          if (n === 1) skipped.mana++;
          break;
        }
        const key = deckKey(main);
        if (input.exclude?.has(key)) continue;
        const reasons: string[] = [];
        const why = signalReason(removed, signalOf(removed.name));
        if (why) reasons.push(why);
        if (aff.shared.length > 0) reasons.push(`${added.name} shares ${aff.shared.join(', ').replace(/_/g, ' ')} with ${removed.name}.`);
        if (n > 1) reasons.push(`Swaps ${n} copies: ${removed.name} ${have} → ${have - n}.`);
        if (fromSide) reasons.push(`${added.name} comes in from the sideboard (${inSide} there); ${removed.name} goes to the sideboard.`);
        if (removed.isLand !== added.isLand) reasons.push(`Lands ${lands} → ${landsAfter}.`);
        if (inDeck > 0) reasons.push(`${added.name} ${inDeck} → ${inDeck + n} copies.`);
        group.push({ key, substitution, main, priority: rp + aff.score - 0.05 * (n - 1), reasons });
      }
    }
    group.sort((a, b) => b.priority - a.priority || a.substitution.add.localeCompare(b.substitution.add) || copiesOf(a.substitution) - copiesOf(b.substitution));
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
