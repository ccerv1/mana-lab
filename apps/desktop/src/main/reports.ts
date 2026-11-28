import { cardPerformanceFromCounts, summarizeMatchup } from '@mana-lab/analytics';
import type { Store } from '@mana-lab/database';
import type { SimulationGameResult } from '@mana-lab/domain';
import type { DeckRef, ExperimentDetail, ExperimentProgress, MatchupReport } from '../shared/api.js';

function deckRef(store: Store, versionId: string): DeckRef {
  const v = store.decks.getVersion(versionId);
  const d = v ? store.decks.getDeck(v.deckId) : undefined;
  // An optimizer candidate is named by its changes ("Candidate: −1 Power Sink, +1 Spell Blast").
  const name = d?.kind === 'optimizer' && v?.notes ? v.notes.replace(/^Optimizer candidate: /, 'Candidate: ') : (d?.name ?? '(deleted deck)');
  return { deckId: d?.id ?? '', versionId, name, versionNumber: v?.versionNumber ?? 0 };
}

/** Everything the results screen shows, computed from persisted engine results only. */
export function experimentDetail(store: Store, experimentId: string, progress: ExperimentProgress | null): ExperimentDetail {
  const experiment = store.experiments.get(experimentId);
  if (!experiment) throw new Error('Experiment not found');
  // Columns and SQL counts instead of every game's JSON: fast for 100,000-game experiments.
  const matchups: MatchupReport[] = store.experiments.matchups(experimentId).map((m) => ({
    matchupId: m.id,
    deckA: deckRef(store, m.deckVersionAId),
    deckB: deckRef(store, m.deckVersionBId),
    gamesRequested: m.gamesRequested,
    summary: summarizeMatchup(store.experiments.summaryResults(m.id), m.deckVersionAId, m.deckVersionBId),
    cardsA: cardPerformanceFromCounts(store.experiments.cardCounts(m.id, 0)),
    cardsB: cardPerformanceFromCounts(store.experiments.cardCounts(m.id, 1)),
  }));
  const originalId = experiment.config.reproduces;
  const original = originalId ? store.experiments.get(originalId) : undefined;
  const reproduction = original ? { originalId: original.id, originalName: original.name, ...store.experiments.compareRuns(original.id, experimentId) } : null;
  return { experiment, matchups, engineCommits: store.experiments.engineCommits(experimentId), progress, reproduction };
}

const CSV_COLUMNS = [
  'experiment_id',
  'experiment_name',
  'matchup',
  'game_index',
  'seed',
  'deck_a',
  'deck_a_version',
  'deck_b',
  'deck_b_version',
  'starting_deck',
  'outcome',
  'winner_deck',
  'turns',
  'duration_ms',
  'win_condition',
  'deck_a_final_life',
  'deck_b_final_life',
  'deck_a_mulligans',
  'deck_b_mulligans',
  'error',
  'engine_commit',
] as const;

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per recorded game. Excluded games (timeouts, errors, turn limits) are included with their outcome. */
export function resultsCsv(store: Store, experimentId: string): string {
  const experiment = store.experiments.get(experimentId);
  if (!experiment) throw new Error('Experiment not found');
  const lines = [CSV_COLUMNS.join(',')];
  for (const m of store.experiments.matchups(experimentId)) {
    const a = deckRef(store, m.deckVersionAId);
    const b = deckRef(store, m.deckVersionBId);
    const name = (seat: number | null) => (seat === 0 ? a.name : seat === 1 ? b.name : '');
    for (const r of store.experiments.resultRows(experimentId)) {
      if (r.matchupId !== m.id) continue;
      lines.push(
        [
          experiment.id,
          experiment.name,
          m.position + 1,
          r.gameIndex,
          r.seed,
          a.name,
          a.versionNumber,
          b.name,
          b.versionNumber,
          name(r.startingSeat),
          r.outcome,
          r.outcome === 'win' ? name(r.winnerSeat) : '',
          r.turns,
          r.durationMs,
          r.winCondition,
          r.aFinalLife,
          r.bFinalLife,
          r.aMulligans,
          r.bMulligans,
          r.error,
          r.engineCommit,
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

export interface ExperimentExport {
  format: 'mana-lab-experiment';
  formatVersion: 1;
  exportedAt: string;
  experiment: ExperimentDetail['experiment'];
  engineCommits: string[];
  decks: Array<DeckRef & { dckText: string }>;
  matchups: Array<Omit<MatchupReport, 'cardsA' | 'cardsB'> & { cardsA: MatchupReport['cardsA']; cardsB: MatchupReport['cardsB'] }>;
  results: SimulationGameResult[];
}

/** Self-contained export: configuration, exact deck lists, engine commit(s), summaries and every game. */
export function experimentJson(store: Store, experimentId: string): ExperimentExport {
  const detail = experimentDetail(store, experimentId, null);
  const versionIds = new Set(detail.matchups.flatMap((m) => [m.deckA.versionId, m.deckB.versionId]));
  return {
    format: 'mana-lab-experiment',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    experiment: detail.experiment,
    engineCommits: detail.engineCommits,
    decks: [...versionIds].map((v) => ({ ...deckRef(store, v), dckText: store.decks.getVersion(v)?.dckText ?? '' })),
    matchups: detail.matchups,
    results: store.experiments.results({ experimentId }),
  };
}

export function safeFileName(name: string): string {
  return name.replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'export';
}
