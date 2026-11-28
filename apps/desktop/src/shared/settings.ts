import { z } from 'zod';

export const DeckRulesSchema = z.object({
  minMainDeck: z.number().int().min(1).max(500),
  maxMainDeck: z.number().int().min(1).max(500).nullable(),
  maxSideboard: z.number().int().min(0).max(100).nullable(),
  maxCopies: z.number().int().min(1).max(100),
  banned: z.array(z.string().max(200)).max(500),
  restricted: z.array(z.string().max(200)).max(500),
  allowedSets: z.array(z.string().max(10)).max(500).nullable(),
});

/** User-adjustable resource limits (spec 17.4). Conservative defaults; tune after benchmarking. */
export const AppSettingsSchema = z.object({
  /** Simulation worker processes. Each is a JVM of roughly heapMbPerWorker + overhead. */
  workers: z.number().int().min(1).max(32),
  heapMbPerWorker: z.number().int().min(512).max(16_384),
  /** Games per engine batch (spec 11.3: 25-100). */
  batchSize: z.number().int().min(1).max(1000),
  /** Per-game time budget; exceeding it records a timeout, never a loss. */
  gameTimeoutMs: z.number().int().min(5_000).max(3_600_000),
  /** Default turn limit for new experiments (null = none). */
  maxTurns: z.number().int().min(4).max(500).nullable(),
  defaultGames: z.number().int().min(1).max(100_000),
  /** java executable; a bundled runtime replaces this in Phase 6. */
  javaPath: z.string().min(1),
  /** Download card images from Scryfall when first shown (cached locally). */
  downloadImages: z.boolean(),
  imageCacheMb: z.number().int().min(50).max(20_000),
  /** House rules applied on top of Forge's Constructed validation. */
  deckRules: DeckRulesSchema,
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export function defaultSettings(cpuCount: number): AppSettings {
  return {
    // Forge's AI is multi-threaded; four workers on four cores gave only 1.5x (docs/forge-integration.md).
    workers: Math.max(1, Math.min(4, Math.floor(cpuCount / 2))),
    heapMbPerWorker: 1536,
    batchSize: 50,
    gameTimeoutMs: 120_000,
    maxTurns: 80,
    defaultGames: 100,
    javaPath: 'java',
    downloadImages: true,
    imageCacheMb: 500,
    deckRules: { minMainDeck: 60, maxMainDeck: null, maxSideboard: 15, maxCopies: 4, banned: [], restricted: [], allowedSets: null },
  };
}
