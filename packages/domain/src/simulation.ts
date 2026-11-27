import { z } from 'zod';
import { GameEventSchema, GameStateSchema } from './game.js';

/** Batch simulation contracts (spec 11). */

export const SimulationOutcomeSchema = z.enum(['win', 'draw', 'turn_limit', 'timeout', 'error', 'cancelled']);
export type SimulationOutcome = z.infer<typeof SimulationOutcomeSchema>;

export const CardGameStatSchema = z.object({
  drawn: z.number().int(),
  openingHand: z.number().int(),
  cast: z.number().int(),
  landsPlayed: z.number().int(),
  /**
   * Spec 12.2 metrics (bridge 0.2+; absent in results recorded earlier). Conservative attribution:
   * damage counts only while the card's owner controls it and only against the opponent or the
   * opponent's creatures; a countered or fizzled spell is not "resolved".
   */
  resolved: z.number().int().optional(),
  /** Sum of the (global) turn numbers on which copies were cast; / cast = average cast turn. */
  castTurnSum: z.number().int().optional(),
  damageToPlayers: z.number().int().optional(),
  damageToCreatures: z.number().int().optional(),
  /** Copies still in hand when the game ended. */
  unusedAtEnd: z.number().int().optional(),
});
export type CardGameStat = z.infer<typeof CardGameStatSchema>;

export const SimulationPlayerResultSchema = z.object({
  seat: z.number().int(),
  deckId: z.string(),
  finalLife: z.number().nullable(),
  poison: z.number().nullable(),
  mulligans: z.number().int(),
  lossReason: z.string().nullable(),
  cards: z.record(z.string(), CardGameStatSchema).optional(),
});

/**
 * Full log of a recorded game (spec 9.5): the normalized engine events and a board snapshot at each
 * step. Recorded simulation games show both hands (AI-versus-AI analysis).
 */
export const GameLogSchema = z.object({
  events: z.array(GameEventSchema),
  snapshots: z.array(z.object({ afterSequence: z.number().int(), state: GameStateSchema })),
  truncated: z.boolean(),
});
export type GameLog = z.infer<typeof GameLogSchema>;

export const SimulationGameResultSchema = z.object({
  simulationId: z.string(),
  gameIndex: z.number().int(),
  seed: z.string().nullable(),
  outcome: SimulationOutcomeSchema,
  winnerSeat: z.number().int().nullable(),
  winnerDeckId: z.string().nullable(),
  startingSeat: z.number().int(),
  turns: z.number().int(),
  durationMs: z.number(),
  winCondition: z.string().nullable(),
  error: z.string().nullable(),
  players: z.array(SimulationPlayerResultSchema).length(2),
  /** Present only for games listed in recordGameIndices. */
  log: GameLogSchema.optional(),
});
export type SimulationGameResult = z.infer<typeof SimulationGameResultSchema>;

export const SimulationStatusSchema = z.object({
  simulationId: z.string(),
  status: z.enum(['pending', 'running', 'completed', 'cancelled', 'failed']),
  completedGames: z.number().int(),
  totalGames: z.number().int(),
  winsBySeat: z.tuple([z.number().int(), z.number().int()]),
  outcomes: z.record(z.string(), z.number().int()),
  workerHealthy: z.boolean(),
});
export type SimulationStatus = z.infer<typeof SimulationStatusSchema>;

/** One batch for one engine worker: a single pairing, a contiguous slice of game indices. */
export const SimulationBatchInputSchema = z.object({
  simulationId: z.string().optional(),
  decks: z
    .array(z.object({ id: z.string(), deck: z.string() }))
    .length(2),
  games: z.number().int().min(1).max(100_000),
  gameIndexOffset: z.number().int().min(0).optional(),
  startingPlayer: z.enum(['alternating', 'random']).optional(),
  baseSeed: z.number().int().nullable().optional(),
  maxTurns: z.number().int().positive().nullable().optional(),
  gameTimeoutMs: z.number().int().positive().optional(),
  aiProfiles: z.tuple([z.string().nullable(), z.string().nullable()]).optional(),
  cardTelemetry: z.boolean().optional(),
  /** Absolute game indices whose full log (events + step snapshots) is returned. */
  recordGameIndices: z.array(z.number().int().min(0)).max(100_000).optional(),
});
export type SimulationBatchInput = z.infer<typeof SimulationBatchInputSchema>;

/** Experiment definition (spec 11.1). Expanded by the scheduler into batches. */
export const ExperimentConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  deckVersionIds: z.array(z.string()).min(2),
  mode: z.enum(['head_to_head', 'round_robin', 'variant_comparison']),
  gamesPerMatchup: z.number().int().positive(),
  startingPlayer: z.enum(['random', 'alternating']),
  baseSeed: z.string().optional(),
  maxTurns: z.number().int().positive().optional(),
  timeoutMs: z.number().int().positive(),
  workers: z.number().int().positive(),
  logging: z.enum(['summary', 'sampled', 'full']),
  /** One entry per seat; empty string means Forge's default profile. */
  aiProfileIds: z.array(z.string()),
  /** Games per engine batch (spec 11.3 recommends 25-100). */
  batchSize: z.number().int().min(1).max(1000).optional(),
  /** Set on a re-run: the experiment whose deck versions and seeds this one repeats. */
  reproduces: z.string().optional(),
});
export type ExperimentConfig = z.infer<typeof ExperimentConfigSchema>;
