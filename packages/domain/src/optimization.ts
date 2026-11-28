import { z } from 'zod';

/** Deck optimization settings (spec 13). Stored with the run; validated at every boundary. */

export const SearchConstraintsSchema = z.object({
  locked: z.array(z.string().min(1).max(200)).max(200),
  excluded: z.array(z.string().min(1).max(200)).max(500),
  minLands: z.number().int().min(0).max(200),
  maxLands: z.number().int().min(0).max(200),
  allowedColors: z.string().regex(/^[WUBRG]*$/),
  preferredSets: z.array(z.string().min(1).max(10)).max(300).nullable(),
  roleMatching: z.enum(['same_role', 'same_type', 'any']),
  /** Most copies one change may swap (default 1). */
  maxCopies: z.number().int().min(1).max(4).optional(),
  /** Sideboard cards may be swapped into the main deck (default false). */
  useSideboard: z.boolean().optional(),
});

export const OptimizationConfigSchema = z
  .object({
    name: z.string().min(1).max(200),
    baselineVersionId: z.string().min(1),
    /** Opponents the search optimizes against, with their importance. */
    opponents: z.array(z.object({ versionId: z.string().min(1), weight: z.number().min(0.1).max(100) })).min(1).max(12),
    /** Opponents used only in the validation run (not seen by the search). */
    holdoutVersionIds: z.array(z.string().min(1)).max(12),
    objective: z.enum(['weighted', 'worst_case']),
    minimumWinRate: z.number().min(0).max(1).nullable(),
    constraints: SearchConstraintsSchema,
    /** Which new cards may be added: copies owned, copies owned and not used by other decks, or any card. */
    collection: z.enum(['owned', 'unassigned', 'any']),
    /** Basic lands count as unlimited (most players do not record them). */
    basicLandsUnlimited: z.boolean(),
    /** Rounds of substitutions (each round starts from the previous round's best deck). */
    maxSubstitutions: z.number().int().min(1).max(10),
    budget: z.object({
      baselineGames: z.number().int().min(1).max(100_000),
      stages: z.array(z.object({ candidates: z.number().int().min(1).max(500), games: z.number().int().min(1).max(100_000) })).min(1).max(8),
      validationGames: z.number().int().min(1).max(100_000),
    }),
    baseSeed: z.string().regex(/^\d{1,9}$/),
    maxTurns: z.number().int().positive().nullable(),
    timeoutMs: z.number().int().positive(),
    workers: z.number().int().min(1).max(32),
    /** AI profile for the optimized deck and for its opponents ('' = Forge's default). */
    aiProfileIds: z.tuple([z.string(), z.string()]),
  })
  .refine((c) => c.constraints.minLands <= c.constraints.maxLands, { message: 'Minimum lands exceed maximum lands', path: ['constraints', 'minLands'] })
  .refine((c) => !c.opponents.some((o) => c.holdoutVersionIds.includes(o.versionId)), {
    message: 'An opponent cannot also be a held-out opponent',
    path: ['holdoutVersionIds'],
  });
export type OptimizationConfig = z.infer<typeof OptimizationConfigSchema>;

/** `copies` copies of `remove` out, as many of `add` in (one copy when absent). */
const SubstitutionSchema = z.object({
  remove: z.string(),
  add: z.string(),
  copies: z.number().int().min(1).max(4).optional(),
  /** The added copies come from the sideboard and the removed copies go to it. */
  fromSideboard: z.boolean().optional(),
});

/** Search bookkeeping. Every win rate is recomputed from the experiments it names. */
export const OptimizationStateSchema = z.object({
  phase: z.enum(['baseline', 'search', 'validation', 'done']),
  baselineExperimentId: z.string().nullable(),
  rounds: z.array(
    z.object({
      index: z.number().int(),
      /** The deck this round starts from (the control in every stage). */
      deckVersionId: z.string(),
      generated: z.number().int(),
      skipped: z.record(z.string(), z.number().int()),
      candidates: z.array(
        z.object({
          versionId: z.string(),
          substitution: SubstitutionSchema,
          reasons: z.array(z.string()),
          /** Index of the last stage it played; null while it is still in the running. */
          eliminatedAfterStage: z.number().int().nullable(),
        }),
      ),
      rejected: z.array(z.object({ substitution: SubstitutionSchema, by: z.enum(['house_rules', 'forge']), reason: z.string() })),
      stages: z.array(z.object({ index: z.number().int(), games: z.number().int(), experimentId: z.string() })),
      winnerVersionId: z.string().nullable(),
      outcome: z.enum(['improved', 'plateau', 'no_candidates']).nullable(),
    }),
  ),
  finalVersionId: z.string().nullable(),
  /** Changes from the baseline to the final deck, in the order they were found. */
  changes: z.array(SubstitutionSchema),
  validationExperimentId: z.string().nullable(),
  savedVersionId: z.string().nullable(),
});
export type OptimizationState = z.infer<typeof OptimizationStateSchema>;

export const EMPTY_OPTIMIZATION_STATE: OptimizationState = {
  phase: 'baseline',
  baselineExperimentId: null,
  rounds: [],
  finalVersionId: null,
  changes: [],
  validationExperimentId: null,
  savedVersionId: null,
};
