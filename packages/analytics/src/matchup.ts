import type { SimulationGameResult, SimulationOutcome } from '@mana-lab/domain';
import { histogram, mean, median, wilsonInterval, type Interval } from './stats.js';

/**
 * Matchup reporting (spec 11.4-11.5).
 *
 * Methodology:
 *  - Win rates are computed over decisive games only (one deck won). Draws, turn-limit games,
 *    timeouts, engine errors and cancellations are excluded from the denominator and reported
 *    separately, so a failure can never count as a loss.
 *  - Confidence intervals are Wilson score intervals (95%).
 *  - "On the play" means the deck's seat took the first turn.
 */
export interface MatchupSummary {
  deckA: string;
  deckB: string;
  totalGames: number;
  decisiveGames: number;
  winsA: number;
  winsB: number;
  outcomes: Record<SimulationOutcome, number>;
  /** Excluded games: everything that is not a win for either deck. */
  excludedGames: number;
  winRateA: Interval;
  drawRate: number;
  onThePlayA: { games: number; wins: number; winRate: Interval };
  onTheDrawA: { games: number; wins: number; winRate: Interval };
  turns: { mean: number; median: number; histogram: Array<[number, number]> };
  /** Decisive games by final turn, split by winner (for "who wins long games"). */
  decisiveTurns: Array<{ turns: number; winsA: number; winsB: number }>;
  durationMs: { mean: number; median: number };
  mulliganRate: { A: number; B: number };
  averageFinalLifeOfWinner: number;
}

const OUTCOMES: SimulationOutcome[] = ['win', 'draw', 'turn_limit', 'timeout', 'error', 'cancelled'];

function seatOf(r: SimulationGameResult, deckId: string): number {
  const p = r.players.find((pl) => pl.deckId === deckId);
  if (!p) throw new Error(`deck ${deckId} not in game ${r.simulationId}#${r.gameIndex}`);
  return p.seat;
}

export function summarizeMatchup(results: readonly SimulationGameResult[], deckA: string, deckB: string): MatchupSummary {
  const outcomes = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<SimulationOutcome, number>;
  let winsA = 0;
  let winsB = 0;
  const play = { games: 0, wins: 0 };
  const draw = { games: 0, wins: 0 };
  const completedTurns: number[] = [];
  const durations: number[] = [];
  let mullA = 0;
  let mullB = 0;
  const winnerLife: number[] = [];
  const byTurn = new Map<number, { winsA: number; winsB: number }>();

  for (const r of results) {
    outcomes[r.outcome]++;
    const seatA = seatOf(r, deckA);
    const pA = r.players[seatA];
    const pB = r.players[1 - seatA];
    if (r.outcome === 'win' || r.outcome === 'draw' || r.outcome === 'turn_limit') {
      completedTurns.push(r.turns);
      durations.push(r.durationMs);
      if (pA && pA.mulligans > 0) mullA++;
      if (pB && pB.mulligans > 0) mullB++;
    }
    if (r.outcome !== 'win' || r.winnerSeat === null) continue;
    const aWon = r.winnerSeat === seatA;
    if (aWon) winsA++;
    else winsB++;
    const t = byTurn.get(r.turns) ?? { winsA: 0, winsB: 0 };
    if (aWon) t.winsA++;
    else t.winsB++;
    byTurn.set(r.turns, t);
    const bucket = r.startingSeat === seatA ? play : draw;
    bucket.games++;
    if (aWon) bucket.wins++;
    const w = r.players[r.winnerSeat];
    if (w?.finalLife !== null && w?.finalLife !== undefined) winnerLife.push(w.finalLife);
  }

  const decisive = winsA + winsB;
  const played = completedTurns.length;
  return {
    deckA,
    deckB,
    totalGames: results.length,
    decisiveGames: decisive,
    winsA,
    winsB,
    outcomes,
    excludedGames: results.length - decisive,
    winRateA: wilsonInterval(winsA, decisive),
    drawRate: played === 0 ? Number.NaN : (outcomes.draw + outcomes.turn_limit) / played,
    onThePlayA: { ...play, winRate: wilsonInterval(play.wins, play.games) },
    onTheDrawA: { ...draw, winRate: wilsonInterval(draw.wins, draw.games) },
    turns: { mean: mean(completedTurns), median: median(completedTurns), histogram: [...histogram(completedTurns).entries()] },
    decisiveTurns: [...byTurn.entries()].sort((x, y) => x[0] - y[0]).map(([turns, v]) => ({ turns, ...v })),
    durationMs: { mean: mean(durations), median: median(durations) },
    mulliganRate: { A: played ? mullA / played : Number.NaN, B: played ? mullB / played : Number.NaN },
    averageFinalLifeOfWinner: mean(winnerLife),
  };
}

export interface MatrixMatchup {
  deckA: { id: string; name: string };
  deckB: { id: string; name: string };
  winsA: number;
  winsB: number;
}

export interface MatrixCell {
  wins: number;
  losses: number;
  /** Win rate of the row deck against the column deck over decisive games. */
  winRate: Interval;
}

export interface MatchupMatrix {
  decks: Array<{ id: string; name: string }>;
  /** cells[row][col], undefined where the two decks did not meet (and on the diagonal). */
  cells: Record<string, Record<string, MatrixCell | undefined>>;
  /** Each deck's decisive games pooled over all its matchups, best first. */
  standings: Array<{ id: string; name: string; wins: number; losses: number; winRate: Interval }>;
}

/**
 * Round-robin / gauntlet summary (spec 11.7) from per-matchup decisive results. Draws, turn limits,
 * timeouts and errors are excluded, as everywhere else. Pooled standings weight each matchup by its
 * decisive games.
 */
export function matchupMatrix(matchups: readonly MatrixMatchup[]): MatchupMatrix {
  const decks = new Map<string, string>();
  for (const m of matchups) {
    decks.set(m.deckA.id, m.deckA.name);
    decks.set(m.deckB.id, m.deckB.name);
  }
  const cells: MatchupMatrix['cells'] = Object.fromEntries([...decks.keys()].map((id) => [id, {}]));
  const pooled = new Map<string, { wins: number; losses: number }>([...decks.keys()].map((id) => [id, { wins: 0, losses: 0 }]));
  const add = (row: string, col: string, wins: number, losses: number) => {
    const prev = cells[row]![col];
    const w = (prev?.wins ?? 0) + wins;
    const l = (prev?.losses ?? 0) + losses;
    cells[row]![col] = { wins: w, losses: l, winRate: wilsonInterval(w, w + l) };
    const p = pooled.get(row)!;
    p.wins += wins;
    p.losses += losses;
  };
  for (const m of matchups) {
    add(m.deckA.id, m.deckB.id, m.winsA, m.winsB);
    add(m.deckB.id, m.deckA.id, m.winsB, m.winsA);
  }
  const standings = [...pooled.entries()]
    .map(([id, p]) => ({ id, name: decks.get(id)!, wins: p.wins, losses: p.losses, winRate: wilsonInterval(p.wins, p.wins + p.losses) }))
    .sort((a, b) => (b.winRate.point || 0) - (a.winRate.point || 0) || b.wins - a.wins || a.name.localeCompare(b.name));
  return { decks: [...decks.entries()].map(([id, name]) => ({ id, name })), cells, standings };
}
