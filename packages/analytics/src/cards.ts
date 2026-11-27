import type { SimulationGameResult } from '@mana-lab/domain';
import { wilsonInterval, type Interval } from './stats.js';

/**
 * Per-card observations for one deck across decisive simulated games (spec 12.2).
 *
 * These are correlations, not causal effects (spec 12.4): a finisher's "win rate when cast" is
 * inflated because it is cast in games already being won. Use them to form hypotheses and test
 * those with controlled deck-variant experiments.
 */
export interface CardPerformance {
  card: string;
  games: number;
  gamesDrawn: number;
  gamesInOpeningHand: number;
  gamesCast: number;
  copiesDrawn: number;
  copiesCast: number;
  drawFrequency: number;
  openingHandFrequency: number;
  castFrequency: number;
  /** Copies cast per copy drawn (lands: copies played per copy drawn). */
  castConversion: number;
  winRateWhenDrawn: Interval;
  winRateWhenCast: Interval;
  winRateWhenNotDrawn: Interval;
}

export function cardPerformance(results: readonly SimulationGameResult[], deckId: string): CardPerformance[] {
  const acc = new Map<
    string,
    { drawnGames: number; drawnWins: number; openGames: number; castGames: number; castWins: number; copiesDrawn: number; copiesCast: number }
  >();
  let games = 0;
  let wins = 0;
  for (const r of results) {
    if (r.outcome !== 'win' || r.winnerSeat === null) continue;
    const me = r.players.find((p) => p.deckId === deckId);
    if (!me?.cards) continue;
    games++;
    const won = r.winnerSeat === me.seat;
    if (won) wins++;
    for (const [card, s] of Object.entries(me.cards)) {
      const a = acc.get(card) ?? { drawnGames: 0, drawnWins: 0, openGames: 0, castGames: 0, castWins: 0, copiesDrawn: 0, copiesCast: 0 };
      const used = s.cast + s.landsPlayed;
      if (s.drawn > 0) {
        a.drawnGames++;
        if (won) a.drawnWins++;
      }
      if (s.openingHand > 0) a.openGames++;
      if (used > 0) {
        a.castGames++;
        if (won) a.castWins++;
      }
      a.copiesDrawn += s.drawn;
      a.copiesCast += used;
      acc.set(card, a);
    }
  }
  return [...acc.entries()]
    .map(([card, a]) => ({
      card,
      games,
      gamesDrawn: a.drawnGames,
      gamesInOpeningHand: a.openGames,
      gamesCast: a.castGames,
      copiesDrawn: a.copiesDrawn,
      copiesCast: a.copiesCast,
      drawFrequency: games ? a.drawnGames / games : Number.NaN,
      openingHandFrequency: games ? a.openGames / games : Number.NaN,
      castFrequency: games ? a.castGames / games : Number.NaN,
      castConversion: a.copiesDrawn ? a.copiesCast / a.copiesDrawn : Number.NaN,
      winRateWhenDrawn: wilsonInterval(a.drawnWins, a.drawnGames),
      winRateWhenCast: wilsonInterval(a.castWins, a.castGames),
      winRateWhenNotDrawn: wilsonInterval(wins - a.drawnWins, games - a.drawnGames),
    }))
    .sort((x, y) => y.gamesDrawn - x.gamesDrawn || x.card.localeCompare(y.card));
}
