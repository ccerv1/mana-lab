/**
 * Successive halving (spec 13.4): many candidates get a few games, the best part of them get more,
 * and so on, so weak variants do not consume thousands of games. Every stage also replays the
 * current deck ("control") with the same seeds, which gives each stage a matched reference.
 */

export interface StagePlan {
  /** Candidates entering the stage (the control is extra). */
  candidates: number;
  /** Games per candidate per opponent in this stage. */
  games: number;
}

export interface OptimizerBudget {
  /** Games per opponent for the starting deck before any candidate (gives the card observations). */
  baselineGames: number;
  stages: StagePlan[];
  /** Games per deck per opponent in the independent validation run. */
  validationGames: number;
}

export type BudgetPreset = 'quick' | 'standard' | 'thorough';

/** Defaults; at ~60 games/min (4 workers on the reference machine) quick takes about half an hour per opponent. */
export const BUDGET_PRESETS: Record<BudgetPreset, OptimizerBudget> = {
  quick: { baselineGames: 100, stages: [{ candidates: 12, games: 40 }, { candidates: 3, games: 160 }], validationGames: 300 },
  standard: {
    baselineGames: 200,
    stages: [{ candidates: 32, games: 50 }, { candidates: 8, games: 200 }, { candidates: 2, games: 800 }],
    validationGames: 1000,
  },
  // The funnel of spec 13.4: 100 x 50, 25 x 200, 5 x 1,000, then 3,000 validation games.
  thorough: {
    baselineGames: 500,
    stages: [{ candidates: 100, games: 50 }, { candidates: 25, games: 200 }, { candidates: 5, games: 1000 }],
    validationGames: 3000,
  },
};

/** Checks that stages shrink and grow sensibly. Returns problems, empty when fine. */
export function budgetProblems(b: OptimizerBudget): string[] {
  const out: string[] = [];
  if (b.stages.length === 0) out.push('At least one stage is needed.');
  b.stages.forEach((s, i) => {
    if (s.candidates < 1 || s.games < 1) out.push(`Stage ${i + 1} needs at least one candidate and one game.`);
    const prev = b.stages[i - 1];
    if (prev && s.candidates > prev.candidates) out.push(`Stage ${i + 1} cannot keep more candidates than stage ${i} had.`);
  });
  if (b.baselineGames < 1) out.push('The baseline needs at least one game per opponent.');
  if (b.validationGames < 1) out.push('Validation needs at least one game per deck and opponent.');
  return out;
}

export interface PlannedGames {
  baseline: number;
  /** Search games per round (candidates plus the control in every stage). */
  perRound: number;
  /** Upper bound over all rounds (rounds stop early when nothing beats the current deck). */
  search: number;
  validation: number;
  total: number;
}

export function plannedGames(b: OptimizerBudget, opponents: number, holdouts: number, rounds: number): PlannedGames {
  const baseline = b.baselineGames * opponents;
  const perRound = b.stages.reduce((n, s) => n + (s.candidates + 1) * s.games * opponents, 0);
  const search = perRound * rounds;
  const validation = 2 * b.validationGames * (opponents + holdouts);
  return { baseline, perRound, search, validation, total: baseline + search + validation };
}

/**
 * Seed offsets that keep every phase's games independent: the baseline, each round's stages and the
 * validation run never share a seed. Within a stage all decks share seeds (common random numbers);
 * results are still analysed as independent samples (spec 13.5).
 */
export function seedOffset(phase: { kind: 'baseline' } | { kind: 'stage'; round: number; stage: number } | { kind: 'validation' }): number {
  if (phase.kind === 'baseline') return 0;
  if (phase.kind === 'validation') return 900_000_000;
  return (1 + phase.round * 32 + phase.stage) * 1_000_000;
}
