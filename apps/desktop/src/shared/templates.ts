import type { DeckList } from '@mana-lab/domain';

/**
 * Bundled experiment templates (spec 16.1). A variant template changes a bundled deck in a fixed
 * way; the copies needed to keep the deck size go to a card the user picks (the default is only a
 * suggestion). Forge validates the variant before anything is played.
 */

export interface VariantTemplate {
  kind: 'variant';
  id: string;
  title: string;
  question: string;
  deck: string;
  variantName: string;
  /** Fixed changes: copies added (+) or removed (−); 'all' removes every copy. */
  edits: Array<{ card: string; delta: number | 'all' }>;
  /** Card that absorbs the difference so the deck keeps its size. */
  fillDefault: string;
}

export interface RoundRobinTemplate {
  kind: 'round_robin';
  id: string;
  title: string;
  question: string;
  decks: string[];
}

export interface OptimizeTemplate {
  kind: 'optimize';
  id: string;
  title: string;
  question: string;
  deck: string;
}

export type ExperimentTemplate = VariantTemplate | RoundRobinTemplate | OptimizeTemplate;

export const EXPERIMENT_TEMPLATES: ExperimentTemplate[] = [
  {
    kind: 'variant',
    id: 'blue-tempo-islands',
    title: 'Blue Tempo: 22 vs. 23 Islands',
    question: 'Does the additional land improve performance?',
    deck: 'Blue Tempo',
    variantName: '23 Islands',
    edits: [{ card: 'Island', delta: 1 }],
    fillDefault: 'Phantasmal Terrain',
  },
  {
    kind: 'variant',
    id: 'blue-tempo-venom',
    title: 'Blue Tempo: Psychic Venom count',
    question: 'Are four copies better than two?',
    deck: 'Blue Tempo',
    variantName: '2 Psychic Venom',
    edits: [{ card: 'Psychic Venom', delta: -2 }],
    fillDefault: 'Brainstorm',
  },
  {
    kind: 'variant',
    id: 'blue-tempo-power-sink',
    title: 'Blue Tempo: Power Sink count',
    question: 'How valuable is mana denial?',
    deck: 'Blue Tempo',
    variantName: 'no Power Sink',
    edits: [{ card: 'Power Sink', delta: 'all' }],
    fillDefault: 'Counterspell',
  },
  {
    kind: 'variant',
    id: 'dark-dreams-howling-mine',
    title: 'Dark Dreams: Howling Mine',
    question: 'Does symmetrical card draw help or hurt?',
    deck: 'Dark Dreams',
    variantName: 'no Howling Mine',
    edits: [{ card: 'Howling Mine', delta: 'all' }],
    fillDefault: 'Fireball',
  },
  {
    kind: 'variant',
    id: 'dark-dreams-dark-ritual',
    title: 'Dark Dreams: Dark Ritual',
    question: 'Does acceleration outweigh late-game dead draws?',
    deck: 'Dark Dreams',
    variantName: 'no Dark Ritual',
    edits: [{ card: 'Dark Ritual', delta: 'all' }],
    fillDefault: 'Terror',
  },
  {
    kind: 'variant',
    id: 'dark-dreams-hymn',
    title: 'Dark Dreams: Hymn to Tourach',
    question: 'How valuable is early hand disruption?',
    deck: 'Dark Dreams',
    variantName: 'no Hymn to Tourach',
    edits: [{ card: 'Hymn to Tourach', delta: 'all' }],
    fillDefault: 'Control Magic',
  },
  {
    kind: 'round_robin',
    id: 'four-deck-round-robin',
    title: 'Four-deck round robin',
    question: 'Which deck is strongest across matchups?',
    decks: ['Blue Tempo', 'Dark Dreams', 'Azorius Control', 'Green Aggro'],
  },
  {
    kind: 'optimize',
    id: 'collection-optimization',
    title: 'Collection optimization',
    question: 'What improvements are possible without acquiring cards?',
    deck: 'Blue Tempo',
  },
];

const lower = (s: string) => s.toLowerCase();

/** Copies of a card in the main deck. */
export function mainCount(list: DeckList, card: string): number {
  return list.main.filter((e) => lower(e.name) === lower(card)).reduce((n, e) => n + e.quantity, 0);
}

/** The fixed changes as signed copy counts, resolved against the deck ('all' becomes −copies). */
export function resolvedEdits(list: DeckList, t: VariantTemplate): Array<{ card: string; delta: number }> {
  return t.edits.map((e) => ({ card: e.card, delta: e.delta === 'all' ? -mainCount(list, e.card) : e.delta }));
}

/**
 * Applies a variant template. Removals come off the last entries of a card (keeping printings);
 * additions go to an existing entry or a new line. Throws when the deck lacks the copies to remove.
 */
export function applyTemplate(list: DeckList, t: VariantTemplate, fillCard: string): { list: DeckList; changes: Array<{ card: string; delta: number }> } {
  const edits = resolvedEdits(list, t);
  const fill = -edits.reduce((n, e) => n + e.delta, 0);
  const changes = [...edits, ...(fill !== 0 ? [{ card: fillCard, delta: fill }] : [])].filter((c) => c.delta !== 0);
  const main = list.main.map((e) => ({ ...e }));
  for (const c of changes) {
    if (c.delta > 0) {
      const at = main.map((e) => lower(e.name)).lastIndexOf(lower(c.card));
      if (at >= 0) main[at]!.quantity += c.delta;
      else main.push({ name: c.card, quantity: c.delta });
    } else {
      let left = -c.delta;
      for (let i = main.length - 1; i >= 0 && left > 0; i--) {
        const e = main[i]!;
        if (lower(e.name) !== lower(c.card)) continue;
        const take = Math.min(left, e.quantity);
        e.quantity -= take;
        left -= take;
      }
      if (left > 0) throw new Error(`${list.name} has too few copies of ${c.card} to remove ${-c.delta}`);
    }
  }
  if (changes.length === 0) throw new Error('The template changes nothing in this deck');
  return { list: { ...list, main: main.filter((e) => e.quantity > 0) }, changes };
}

export function describeTemplateChanges(changes: ReadonlyArray<{ card: string; delta: number }>): string {
  return changes.map((c) => `${c.delta > 0 ? '+' : '−'}${Math.abs(c.delta)} ${c.card}`).join(', ');
}
