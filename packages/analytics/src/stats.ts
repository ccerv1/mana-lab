/** Descriptive statistics used by the laboratory. Pure functions, no Magic rules. */

export interface Interval {
  point: number;
  low: number;
  high: number;
}

/**
 * Wilson score interval for a binomial proportion (spec 11.5). Returns NaNs for n = 0.
 * z = 1.959964 gives a 95% interval.
 */
export function wilsonInterval(successes: number, n: number, z = 1.959964): Interval {
  if (n <= 0) {
    return { point: Number.NaN, low: Number.NaN, high: Number.NaN };
  }
  if (successes < 0 || successes > n) {
    throw new RangeError(`successes (${successes}) must be within [0, ${n}]`);
  }
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  // The bounds are exactly 0 / 1 at the extremes; avoid floating-point residue there.
  return {
    point: p,
    low: successes === 0 ? 0 : Math.max(0, centre - half),
    high: successes === n ? 1 : Math.min(1, centre + half),
  };
}

/** ln(n!) via a cached table (exact sums; decks are small). */
const lnFactCache: number[] = [0];
function lnFactorial(n: number): number {
  for (let i = lnFactCache.length; i <= n; i++) {
    lnFactCache[i] = (lnFactCache[i - 1] ?? 0) + Math.log(i);
  }
  return lnFactCache[n] ?? 0;
}

export function lnChoose(n: number, k: number): number {
  if (k < 0 || k > n) return Number.NEGATIVE_INFINITY;
  return lnFactorial(n) - lnFactorial(k) - lnFactorial(n - k);
}

/** P(X = k) drawing `draws` cards without replacement from `population` containing `successes`. */
export function hypergeometricPmf(population: number, successes: number, draws: number, k: number): number {
  if (k < 0 || k > draws || k > successes || draws - k > population - successes) return 0;
  return Math.exp(lnChoose(successes, k) + lnChoose(population - successes, draws - k) - lnChoose(population, draws));
}

/** P(X >= k). */
export function hypergeometricAtLeast(population: number, successes: number, draws: number, k: number): number {
  let total = 0;
  for (let i = Math.max(0, k); i <= Math.min(draws, successes); i++) {
    total += hypergeometricPmf(population, successes, draws, i);
  }
  return Math.min(1, total);
}

/**
 * Exact distribution of the number of lands in an opening hand before mulligans (spec 10.3).
 * Index i holds P(exactly i lands).
 */
export function openingHandLandDistribution(deckSize: number, lands: number, handSize = 7): number[] {
  const out: number[] = [];
  for (let k = 0; k <= handSize; k++) {
    out.push(hypergeometricPmf(deckSize, lands, handSize, k));
  }
  return out;
}

/**
 * Probability of having seen at least `k` copies of a card group by a given turn, counting the
 * opening hand plus one draw per turn (minus the first draw when on the play). A documented
 * simplification: ignores mulligans, card draw and library manipulation.
 */
export function probabilityByTurn(
  deckSize: number,
  copies: number,
  turn: number,
  options: { onThePlay: boolean; atLeast?: number; handSize?: number },
): number {
  const handSize = options.handSize ?? 7;
  const seen = Math.min(deckSize, handSize + Math.max(0, turn - (options.onThePlay ? 1 : 0)));
  return hypergeometricAtLeast(deckSize, copies, seen, options.atLeast ?? 1);
}

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? Number.NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function median(xs: readonly number[]): number {
  if (xs.length === 0) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/** Counts of each integer value, e.g. game lengths in turns. */
export function histogram(xs: readonly number[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return new Map([...m.entries()].sort((a, b) => a[0] - b[0]));
}
