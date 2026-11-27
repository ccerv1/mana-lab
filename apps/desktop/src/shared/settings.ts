import { z } from 'zod';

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
  };
}
