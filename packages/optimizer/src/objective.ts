import { wilsonInterval, type Interval } from '@mana-lab/analytics';

/**
 * Multi-opponent objective (spec 13.1): a weighted mean of per-opponent win rates, or the worst
 * matchup. Win rates use decisive games only, so timeouts and engine errors never count as losses.
 */

export interface OpponentRecord {
  opponentId: string;
  wins: number;
  decisive: number;
}

export interface ObjectiveSpec {
  mode: 'weighted' | 'worst_case';
  /** Importance per opponent id (missing = 1). */
  weights: Readonly<Record<string, number>>;
  /** A candidate below this win rate against any opponent ranks after every candidate that is not. */
  minimumWinRate: number | null;
}

export interface ObjectiveValue {
  score: number;
  decisive: number;
  meetsMinimum: boolean;
  perOpponent: Array<OpponentRecord & { winRate: Interval; weight: number }>;
}

export function evaluateObjective(records: readonly OpponentRecord[], spec: ObjectiveSpec): ObjectiveValue {
  const perOpponent = records.map((r) => ({ ...r, winRate: wilsonInterval(r.wins, r.decisive), weight: spec.weights[r.opponentId] ?? 1 }));
  const scored = perOpponent.filter((p) => p.decisive > 0 && p.weight > 0);
  let score = Number.NaN;
  if (scored.length === perOpponent.filter((p) => p.weight > 0).length && scored.length > 0) {
    if (spec.mode === 'worst_case') {
      score = Math.min(...scored.map((p) => p.winRate.point));
    } else {
      const total = scored.reduce((s, p) => s + p.weight, 0);
      score = scored.reduce((s, p) => s + p.weight * p.winRate.point, 0) / total;
    }
  }
  const meetsMinimum = spec.minimumWinRate === null || perOpponent.every((p) => p.decisive > 0 && p.winRate.point >= spec.minimumWinRate!);
  return { score, decisive: perOpponent.reduce((n, p) => n + p.decisive, 0), meetsMinimum, perOpponent };
}

/** Sort order for candidates: meets the minimum, then higher score, then more evidence. NaN last. */
export function compareObjective(a: ObjectiveValue, b: ObjectiveValue): number {
  if (a.meetsMinimum !== b.meetsMinimum) return a.meetsMinimum ? -1 : 1;
  const an = Number.isNaN(a.score);
  const bn = Number.isNaN(b.score);
  if (an !== bn) return an ? 1 : -1;
  if (!an && a.score !== b.score) return b.score - a.score;
  return b.decisive - a.decisive;
}

/** Adds records of the same opponent together (e.g. one candidate's games across stages). */
export function mergeRecords(...lists: ReadonlyArray<readonly OpponentRecord[]>): OpponentRecord[] {
  const out = new Map<string, OpponentRecord>();
  for (const list of lists) {
    for (const r of list) {
      const cur = out.get(r.opponentId) ?? { opponentId: r.opponentId, wins: 0, decisive: 0 };
      cur.wins += r.wins;
      cur.decisive += r.decisive;
      out.set(r.opponentId, cur);
    }
  }
  return [...out.values()];
}
