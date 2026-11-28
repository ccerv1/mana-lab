/**
 * Deck optimization (spec 13). Pure search bookkeeping: which variants to try and how to spend the
 * simulation budget. Whether a candidate is a legal deck is decided by Forge (decks.validate), and
 * every number the optimizer ranks by comes from persisted engine games.
 */

export interface DeckEntry {
  name: string;
  quantity: number;
}

/** Descriptive metadata for a card the optimizer may keep, remove or add (from the Forge catalog). */
export interface PoolCard {
  name: string;
  manaValue: number | null;
  /** Colors of the card (from its mana cost and color indicator), e.g. "UB". */
  colors: string;
  colorIdentity: string;
  isLand: boolean;
  isBasicLand: boolean;
  isCreature: boolean;
  /** Colors its mana abilities produce (WUBRGC), "any", or "". */
  produces: string;
  /** Colors depend on other permanents or a choice; not counted as a source. */
  conditionalMana: boolean;
  /** A repeatable mana ability (lands, rocks, mana creatures). */
  tapAbility: boolean;
  roles: readonly string[];
  setCodes: readonly string[];
  /** Copies a deck may contain under the collection setting; Infinity when unrestricted. */
  available: number;
}

/**
 * The user's preferences (spec 13.2). Deck legality (size, copies, banned cards) is not here: every
 * candidate is checked by Forge and the house rules before it plays.
 */
export interface SearchConstraints {
  /** Cards that must keep every copy. */
  locked: readonly string[];
  /** Cards that must never be added. */
  excluded: readonly string[];
  minLands: number;
  maxLands: number;
  /** Colors (WUBRG) a new card's color identity may use; colorless cards are always allowed. */
  allowedColors: string;
  /** When set, a new card needs a printing in one of these sets. */
  preferredSets: readonly string[] | null;
  /**
   * How closely a new spell must resemble the one it replaces: sharing a role tag, being the same
   * kind (creature / noncreature), or anything. Land swaps are always considered.
   */
  roleMatching: 'same_role' | 'same_type' | 'any';
  /**
   * Most copies one change may swap (1–4, default 1): with 2, "−2 Power Sink +2 Spell Blast" is a
   * candidate next to the one-copy swaps.
   */
  maxCopies?: number;
  /**
   * Cards in the deck's sideboard may come into the main deck, the cut copies going to the
   * sideboard (default false). Such a swap needs no further copies from the collection.
   */
  useSideboard?: boolean;
}

/** One change: remove `copies` copies of `remove` (default 1), add as many copies of `add`. */
export interface Substitution {
  remove: string;
  add: string;
  copies?: number;
  /** The added copies come from the deck's sideboard and the removed copies go to it. */
  fromSideboard?: boolean;
}

/** Card-level observations from the current deck's games, used only to order hypotheses. */
export interface CardSignal {
  gamesDrawn: number;
  gamesNotDrawn: number;
  winRateWhenDrawn: number;
  winRateWhenNotDrawn: number;
  /** Copies cast (or played) per copy drawn. */
  castConversion: number;
  copiesDrawn: number;
}
