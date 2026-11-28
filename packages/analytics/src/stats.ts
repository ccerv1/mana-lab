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

/**
 * Confidence interval for the difference of two independent proportions p1 - p2 (Newcombe's
 * hybrid score interval, method 10, built from the two Wilson intervals). NaNs when either n = 0.
 */
export function differenceInterval(successes1: number, n1: number, successes2: number, n2: number, z = 1.959964): Interval {
  const a = wilsonInterval(successes1, n1, z);
  const b = wilsonInterval(successes2, n2, z);
  if (Number.isNaN(a.point) || Number.isNaN(b.point)) return { point: Number.NaN, low: Number.NaN, high: Number.NaN };
  const d = a.point - b.point;
  return {
    point: d,
    low: d - Math.sqrt((a.point - a.low) ** 2 + (b.high - b.point) ** 2),
    high: d + Math.sqrt((a.high - a.point) ** 2 + (b.point - b.low) ** 2),
  };
}

/**
 * Weighted difference of several independent pairs of proportions, sum w_i (p1_i - p2_i) / sum w_i.
 * With one pair this is exactly differenceInterval (Newcombe). With several, the interval combines
 * Agresti-Caffo adjusted proportions ((x + 1) / (n + 2)), which stays honest when a rate is 0% or
 * 100% in a small sample, where the plain Wald interval collapses to zero width.
 */
export function weightedDifferenceInterval(
  parts: ReadonlyArray<{ weight: number; a: { wins: number; n: number }; b: { wins: number; n: number } }>,
  z = 1.959964,
): Interval {
  const usable = parts.filter((p) => p.weight > 0 && p.a.n > 0 && p.b.n > 0);
  const total = usable.reduce((s, p) => s + p.weight, 0);
  if (usable.length === 0 || total <= 0 || usable.length !== parts.filter((p) => p.weight > 0).length) {
    return { point: Number.NaN, low: Number.NaN, high: Number.NaN };
  }
  if (usable.length === 1) {
    const p = usable[0]!;
    return differenceInterval(p.a.wins, p.a.n, p.b.wins, p.b.n, z);
  }
  let point = 0;
  let centre = 0;
  let variance = 0;
  for (const p of usable) {
    const w = p.weight / total;
    point += w * (p.a.wins / p.a.n - p.b.wins / p.b.n);
    const ta = (p.a.wins + 1) / (p.a.n + 2);
    const tb = (p.b.wins + 1) / (p.b.n + 2);
    centre += w * (ta - tb);
    variance += w * w * ((ta * (1 - ta)) / (p.a.n + 2) + (tb * (1 - tb)) / (p.b.n + 2));
  }
  const half = z * Math.sqrt(variance);
  return { point, low: Math.max(-1, centre - half), high: Math.min(1, centre + half) };
}
