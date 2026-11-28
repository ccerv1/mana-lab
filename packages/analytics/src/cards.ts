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
  /**
   * Spec 12.2 metrics. NaN when the results predate them (older bridge) or there is nothing to
   * divide by. Damage is conservative: only while the owner controls the card, only against the
   * opponent and the opponent's creatures.
   */
  /** Cast spells that resolved (countered or fizzled ones did not). */
  resolutionRate: number;
  /** Mean global turn number on which copies were cast (Forge counts both players' turns). */
  averageCastTurn: number;
  /** Damage to the opponent per game in which the card was drawn. */
  damageToPlayersPerGame: number;
  /** Damage to the opponent's creatures per game in which the card was drawn. */
  damageToCreaturesPerGame: number;
  /** Copies left in hand at the end, per game in which the card was drawn. */
  unusedPerGame: number;
}

/** Per-card counts over a deck's decisive games: the input of the card statistics. */
export interface CardTally {
  drawnGames: number;
  drawnWins: number;
  openGames: number;
  castGames: number;
  castWins: number;
  copiesDrawn: number;
  copiesCast: number;
  /** Totals over games whose results carry the spec 12.2 fields, and those games' counts. */
  spells: number;
  resolved: number;
  castTurnSum: number;
  extended: number;
  extendedDrawn: number;
  dmgPlayers: number;
  dmgCreatures: number;
  unused: number;
}

export interface CardAggregates {
  /** Decisive games with card observations for the deck, and how many it won. */
  games: number;
  wins: number;
  cards: Map<string, CardTally>;
}

const emptyCounts = (): CardTally => ({
  drawnGames: 0,
  drawnWins: 0,
  openGames: 0,
  castGames: 0,
  castWins: 0,
  copiesDrawn: 0,
  copiesCast: 0,
  spells: 0,
  resolved: 0,
  castTurnSum: 0,
  extended: 0,
  extendedDrawn: 0,
  dmgPlayers: 0,
  dmgCreatures: 0,
  unused: 0,
});

/**
 * Counts per card from whole results. The database computes the same counts with SQL over
 * card_game_stats for large experiments (tested to agree); the statistics come from
 * cardPerformanceFromCounts either way.
 */
export function cardAggregates(results: readonly SimulationGameResult[], deckId: string): CardAggregates {
  const cards = new Map<string, CardTally>();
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
      const a = cards.get(card) ?? emptyCounts();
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
      if (s.resolved !== undefined) {
        a.extended++;
        if (s.drawn > 0) a.extendedDrawn++;
        a.spells += s.cast;
        a.resolved += s.resolved;
        a.castTurnSum += s.castTurnSum ?? 0;
        a.dmgPlayers += s.damageToPlayers ?? 0;
        a.dmgCreatures += s.damageToCreatures ?? 0;
        a.unused += s.unusedAtEnd ?? 0;
      }
      cards.set(card, a);
    }
  }
  return { games, wins, cards };
}

export function cardPerformance(results: readonly SimulationGameResult[], deckId: string): CardPerformance[] {
  return cardPerformanceFromCounts(cardAggregates(results, deckId));
}

/** The card statistics (rates and Wilson intervals) from per-card counts. */
export function cardPerformanceFromCounts({ games, wins, cards }: CardAggregates): CardPerformance[] {
  return [...cards.entries()]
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
      resolutionRate: a.spells ? a.resolved / a.spells : Number.NaN,
      averageCastTurn: a.spells ? a.castTurnSum / a.spells : Number.NaN,
      damageToPlayersPerGame: a.extendedDrawn ? a.dmgPlayers / a.extendedDrawn : Number.NaN,
      damageToCreaturesPerGame: a.extendedDrawn ? a.dmgCreatures / a.extendedDrawn : Number.NaN,
      unusedPerGame: a.extendedDrawn ? a.unused / a.extendedDrawn : Number.NaN,
    }))
    .sort((x, y) => y.gamesDrawn - x.gamesDrawn || x.card.localeCompare(y.card));
}
