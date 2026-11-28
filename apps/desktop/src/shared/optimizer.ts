import type { Interval } from '@mana-lab/analytics';
import type { OptimizationConfig } from '@mana-lab/domain';
import type { DeckRef } from './api.js';

/** Deck optimization views (spec 13). Every rate comes from persisted engine games. */

export type OptimizationStatus = 'pending' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';

export interface Substitution {
  remove: string;
  add: string;
  /** Copies swapped; one when absent. */
  copies?: number;
  /** The added copies come from the sideboard and the removed copies go to it. */
  fromSideboard?: boolean;
}

/** "−Power Sink +Spell Blast", "−2 Power Sink +2 Spell Blast", "… (sideboard swap)". */
export function formatSubstitution(s: Substitution): string {
  const n = s.copies ?? 1;
  const text = n === 1 ? `−${s.remove} +${s.add}` : `−${n} ${s.remove} +${n} ${s.add}`;
  return s.fromSideboard ? `${text} (sideboard swap)` : text;
}

export interface OptimizationProgress {
  optimizationId: string;
  status: OptimizationStatus;
  /** What is running, e.g. "Round 1 · stage 2 of 3". */
  phase: string;
  experimentId: string | null;
  /** Games recorded across the whole run. */
  gamesRecorded: number;
  gamesPerMinute: number | null;
  message: string | null;
}

export interface RateWithInterval {
  wins: number;
  decisive: number;
  winRate: Interval;
}

export interface OptimizationListRow {
  id: string;
  name: string;
  status: OptimizationStatus;
  deck: DeckRef;
  opponents: number;
  createdAt: string;
  completedAt: string | null;
  phase: string;
  verdict: Verdict | null;
  changes: Substitution[];
}

export type Verdict = 'improved' | 'inconclusive' | 'worse';

export interface LeaderboardRow {
  versionId: string;
  /** Null for the control (the deck the round started from). */
  substitution: Substitution | null;
  reasons: string[];
  eliminatedAfterStage: number | null;
  score: number;
  meetsMinimum: boolean;
  decisive: number;
  perOpponent: Array<RateWithInterval & { opponentId: string }>;
}

export interface OptimizationDetail {
  optimization: {
    id: string;
    name: string;
    status: OptimizationStatus;
    error: string | null;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
    config: OptimizationConfig;
    phase: 'baseline' | 'search' | 'validation' | 'done';
  };
  deck: DeckRef;
  /** Newest version of the optimized deck (it may have changed since the run started). */
  latestVersion: { id: string; versionNumber: number };
  opponents: Array<DeckRef & { weight: number }>;
  holdouts: DeckRef[];
  planned: { baseline: number; perRound: number; search: number; validation: number; total: number };
  gamesRecorded: number;
  progress: OptimizationProgress | null;
  engineCommits: string[];
  baseline: {
    experimentId: string;
    status: string;
    perOpponent: Array<RateWithInterval & { opponentId: string }>;
    score: number;
  } | null;
  rounds: Array<{
    index: number;
    deckVersionId: string;
    /** Changes from the baseline to the deck this round started from. */
    startChanges: Substitution[];
    generated: number;
    skipped: Record<string, number>;
    rejected: Array<{ substitution: Substitution; by: 'house_rules' | 'forge'; reason: string }>;
    stages: Array<{ index: number; games: number; experimentId: string; status: string; decks: number; gamesRecorded: number; gamesRequested: number }>;
    leaderboard: LeaderboardRow[];
    winnerVersionId: string | null;
    outcome: 'improved' | 'plateau' | 'no_candidates' | null;
  }>;
  recommendation: {
    finalVersionId: string;
    changes: Substitution[];
    /** Net effect on the deck (a card added in one round and removed in another cancels out). */
    net: { remove: Array<{ name: string; count: number }>; add: Array<{ name: string; count: number }> };
    /** Net effect on the sideboard (sideboard swaps move the cut cards there). */
    sideboard: { remove: Array<{ name: string; count: number }>; add: Array<{ name: string; count: number }> };
    /** Copies the recommendation adds and where they come from. */
    collection: Array<{ name: string; inDeck: number; owned: number; neededElsewhere: number; unlimited: boolean }>;
    validation: {
      experimentId: string;
      status: string;
      perOpponent: Array<{ opponent: DeckRef; holdout: boolean; baseline: RateWithInterval; candidate: RateWithInterval; difference: Interval }>;
      /** Weighted over the optimization opponents. */
      baselineScore: number;
      candidateScore: number;
      difference: Interval;
      holdoutDifference: Interval | null;
      verdict: Verdict | null;
    } | null;
    rationale: string[];
    finalDck: string;
    savedVersionId: string | null;
  } | null;
}

export type { OptimizationConfig };
