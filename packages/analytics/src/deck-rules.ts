import type { DeckCardInfo } from './deck.js';

/**
 * House rules for deck construction (spec 10.1): extra restrictions the user configures on top of
 * Forge's own Constructed validation. Copy-limit exceptions (basic lands, "any number of cards
 * named ...") come from Forge's card data.
 */
export interface DeckRules {
  minMainDeck: number;
  maxMainDeck: number | null;
  maxSideboard: number | null;
  maxCopies: number;
  banned: string[];
  restricted: string[];
  /** When set, every card needs a printing in one of these sets (e.g. an "old school" format). */
  allowedSets: string[] | null;
}

export const DEFAULT_DECK_RULES: DeckRules = {
  minMainDeck: 60,
  maxMainDeck: null,
  maxSideboard: 15,
  maxCopies: 4,
  banned: [],
  restricted: [],
  allowedSets: null,
};

export interface DeckRuleProblem {
  kind: 'deck_size' | 'sideboard_size' | 'copies' | 'banned' | 'restricted' | 'set';
  card?: string;
  message: string;
}

export function checkDeckRules(cards: readonly DeckCardInfo[], rules: DeckRules): DeckRuleProblem[] {
  const problems: DeckRuleProblem[] = [];
  const main = cards.filter((c) => c.zone === 'main').reduce((n, c) => n + c.quantity, 0);
  const side = cards.filter((c) => c.zone === 'sideboard').reduce((n, c) => n + c.quantity, 0);
  if (main < rules.minMainDeck) problems.push({ kind: 'deck_size', message: `Main deck has ${main} cards; at least ${rules.minMainDeck} required.` });
  if (rules.maxMainDeck !== null && main > rules.maxMainDeck) {
    problems.push({ kind: 'deck_size', message: `Main deck has ${main} cards; at most ${rules.maxMainDeck} allowed.` });
  }
  if (rules.maxSideboard !== null && side > rules.maxSideboard) {
    problems.push({ kind: 'sideboard_size', message: `Sideboard has ${side} cards; at most ${rules.maxSideboard} allowed.` });
  }

  const byName = new Map<string, { name: string; count: number; info: DeckCardInfo }>();
  for (const c of cards) {
    const k = c.name.toLowerCase();
    const cur = byName.get(k) ?? { name: c.name, count: 0, info: c };
    cur.count += c.quantity;
    byName.set(k, cur);
  }
  const lower = (list: readonly string[]) => new Set(list.map((x) => x.trim().toLowerCase()).filter(Boolean));
  const banned = lower(rules.banned);
  const restricted = lower(rules.restricted);
  const allowed = rules.allowedSets ? new Set(rules.allowedSets.map((s) => s.toUpperCase())) : null;
  for (const [k, { name, count, info }] of byName) {
    if (banned.has(k)) {
      problems.push({ kind: 'banned', card: name, message: `${name} is banned by your house rules.` });
      continue;
    }
    if (restricted.has(k) && count > 1) {
      problems.push({ kind: 'restricted', card: name, message: `${name} is restricted to one copy (deck has ${count}).` });
      continue;
    }
    const limit = info.copyLimit === 'any' || info.isBasicLand ? Infinity : info.copyLimit ? Number(info.copyLimit) : rules.maxCopies;
    if (count > limit) problems.push({ kind: 'copies', card: name, message: `${count} copies of ${name}; at most ${limit} allowed.` });
    if (allowed && info.known && info.setCodes && !info.setCodes.some((s) => allowed.has(s.toUpperCase()))) {
      problems.push({ kind: 'set', card: name, message: `${name} has no printing in the allowed sets.` });
    }
  }
  return problems;
}
