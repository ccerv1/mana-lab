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
