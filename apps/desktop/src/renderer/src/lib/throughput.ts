/**
 * Games per minute measured on this computer from recently completed experiments (wall time from
 * start to completion). The median of the latest five with at least 20 games; null without any.
 */
export function measuredGamesPerMinute(
  experiments: ReadonlyArray<{ status: string; startedAt: string | null; completedAt: string | null; gamesRecorded: number }>,
): { gamesPerMinute: number; basis: number } | null {
  const rates = experiments
    .filter((e) => e.status === 'completed' && e.startedAt && e.completedAt && e.gamesRecorded >= 20)
    .sort((a, b) => (b.completedAt! < a.completedAt! ? -1 : 1))
    .slice(0, 5)
    .map((e) => {
      const minutes = (Date.parse(e.completedAt!) - Date.parse(e.startedAt!)) / 60_000;
      return minutes > 0 ? e.gamesRecorded / minutes : Number.NaN;
    })
    .filter((r) => Number.isFinite(r))
    .sort((a, b) => a - b);
  if (rates.length === 0) return null;
  const mid = Math.floor(rates.length / 2);
  const median = rates.length % 2 ? rates[mid]! : (rates[mid - 1]! + rates[mid]!) / 2;
  return { gamesPerMinute: median, basis: rates.length };
}
