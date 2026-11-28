import { z } from 'zod';

/**
 * Descriptive card metadata exported from Forge's card database (cards.catalog / cards.sets).
 * Used for search, collection and deck analysis; never to decide anything during a game.
 */

export const CatalogPrintingSchema = z.object({
  setCode: z.string(),
  collectorNumber: z.string().nullable(),
  rarity: z.string().nullable(),
  artist: z.string().nullable(),
});
export type CatalogPrinting = z.infer<typeof CatalogPrintingSchema>;

export const CatalogFaceSchema = z.object({
  name: z.string(),
  manaCost: z.string().nullable(),
  typeLine: z.string().nullable(),
  oracleText: z.string().nullable(),
  power: z.string().nullable(),
  toughness: z.string().nullable(),
});

export const CatalogCardSchema = z.object({
  name: z.string(),
  layout: z.string(),
  manaCost: z.string().nullable(),
  manaValue: z.number(),
  colors: z.string(),
  colorIdentity: z.string(),
  typeLine: z.string().nullable(),
  oracleText: z.string().nullable(),
  power: z.string().nullable(),
  toughness: z.string().nullable(),
  isLand: z.boolean(),
  isBasicLand: z.boolean(),
  isCreature: z.boolean(),
  faces: z.array(CatalogFaceSchema),
  /** Ability types in the card's Forge script (Counter, Destroy, DealDamage, Draw, Mana, ...). */
  apis: z.array(z.string()),
  keywords: z.array(z.string()),
  mana: z.object({
    /** Colors its mana abilities can produce (WUBRGC), "any", or "" for none. */
    produces: z.string(),
    /** A repeatable tap ability (lands, rocks, creatures). */
    tapAbility: z.boolean(),
    /** A spell that adds mana (Dark Ritual). */
    ritual: z.boolean(),
    /** Colors depend on other permanents or choices (Fellwar Stone). */
    conditional: z.boolean(),
  }),
  /** False when Forge marks the card as one its AI cannot play well (AI:RemoveDeck:All). */
  aiPlayable: z.boolean().optional(),
  /** Forge's deck-construction exception: "any" (basic lands, Relentless Rats), a number, or null. */
  copyLimit: z.string().nullable().optional(),
  printings: z.array(CatalogPrintingSchema),
});
export type CatalogCard = z.infer<typeof CatalogCardSchema>;

export const CatalogPageSchema = z.object({
  total: z.number().int(),
  offset: z.number().int(),
  cards: z.array(CatalogCardSchema),
});
export type CatalogPage = z.infer<typeof CatalogPageSchema>;

export const CardSetSchema = z.object({
  code: z.string(),
  name: z.string(),
  releaseDate: z.string().nullable(),
  type: z.string().nullable(),
  scryfallCode: z.string().nullable(),
});
export type CardSet = z.infer<typeof CardSetSchema>;
