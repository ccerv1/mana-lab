import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Interval } from '@mana-lab/analytics';
import { formatSubstitution, type OptimizationDetail, type RateWithInterval } from '../../../shared/optimizer';
import { ExperimentStatusBadge } from '../components/status';
import { Badge, Banner, Button, Card, PageHeader, ProgressBar, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { useOptimizerProgress } from '../lib/events';
import { ci, errorMessage, isNum, num, pct, when } from '../lib/format';
import { keys, queryClient } from '../lib/queries';
import { navigate } from '../lib/router';
import { VerdictBadge } from './OptimizePage';

function points(x: number | null | undefined): string {
  return isNum(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}` : '—';
}

function pointsInterval(i: Interval): string {
  return isNum(i.low) && isNum(i.high) ? `${points(i.low)} to ${points(i.high)}` : 'no decisive games yet';
}

/** Half-width of the shared axis: at least ±30 points, wide enough for every interval shown. */
function axisExtent(intervals: readonly Interval[]): number {
  const m = Math.max(0.3, ...intervals.flatMap((i) => [i.low, i.high]).filter(isNum).map(Math.abs));
  return Math.min(1, Math.ceil(m * 10) / 10);
}

/** A difference with its 95% interval on a shared axis; color follows the sign only when the interval excludes 0. */
function DifferenceBar({ d, label, extent }: { d: Interval; label: string; extent: number }) {
  if (!isNum(d.point) || !isNum(d.low) || !isNum(d.high)) return <span className="text-xs text-ink-3">—</span>;
  const w = 180;
  const x = (v: number) => 6 + ((Math.max(-extent, Math.min(extent, v)) + extent) / (2 * extent)) * (w - 12);
  const color = d.low > 0 ? 'var(--div-pos)' : d.high < 0 ? 'var(--div-neg)' : 'var(--ink-3)';
  return (
    <svg width={w} height={18} role="img" aria-label={`${label}: ${points(d.point)} points, 95% interval ${pointsInterval(d)}`}>
      <title>{`${points(d.point)} points (95% CI ${pointsInterval(d)})`}</title>
      <line x1={x(0)} x2={x(0)} y1={1} y2={17} stroke="var(--axis)" strokeWidth={1} />
      <line x1={x(d.low)} x2={x(d.high)} y1={9} y2={9} stroke={color} strokeWidth={2} strokeLinecap="round" />
      <circle cx={x(d.point)} cy={9} r={4} fill={color} stroke="var(--surface)" strokeWidth={2} />
    </svg>
  );
}

function Rate({ r }: { r: RateWithInterval }) {
  return (
    <div className="tnum">
      <span className="text-ink">{pct(r.winRate.point)}</span> <span className="text-xs text-ink-3">{ci(r.winRate)}</span>
      <div className="text-[11px] text-ink-3">
        {num(r.wins)} of {num(r.decisive)} decisive
      </div>
    </div>
  );
}

function Recommendation({ d }: { d: OptimizationDetail }) {
  const rec = d.recommendation!;
  const v = rec.validation;
  const [saved, setSaved] = useState<{ versionNumber: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.optimizer.save({ optimizationId: d.optimization.id }),
    onSuccess: (r) => {
      setSaved({ versionNumber: r.versionNumber });
      // The run now records the saved version; the deck has a new version.
      void queryClient.invalidateQueries({ queryKey: keys.optimization(d.optimization.id) });
      void queryClient.invalidateQueries({ queryKey: keys.decks });
      void queryClient.invalidateQueries({ queryKey: ['deck', d.deck.deckId] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const validated = v?.status === 'completed';
  const extent = v ? axisExtent(v.perOpponent.map((p) => p.difference)) : 0.3;
  const newer = d.latestVersion.id !== d.deck.versionId;
  return (
    <Card title={`Suggested changes to ${d.deck.name} v${d.deck.versionNumber}`} className="mb-5">
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      <div className="grid gap-4 md:grid-cols-2" data-testid="recommended-changes">
        <div>
          <div className="text-xs font-semibold text-ink-2">Remove</div>
          <ul className="mt-1 text-sm text-ink">
            {rec.net.remove.map((c) => (
              <li key={c.name}>
                {c.count} {c.name}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="text-xs font-semibold text-ink-2">Add</div>
          <ul className="mt-1 text-sm text-ink">
            {rec.net.add.map((c) => (
              <li key={c.name}>
                {c.count} {c.name}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {(rec.sideboard.remove.length > 0 || rec.sideboard.add.length > 0) && (
        <div className="mt-3 text-sm text-ink" data-testid="recommended-sideboard">
          <span className="text-xs font-semibold text-ink-2">Sideboard: </span>
          {[...rec.sideboard.remove.map((c) => `−${c.count} ${c.name}`), ...rec.sideboard.add.map((c) => `+${c.count} ${c.name}`)].join(', ')}
        </div>
      )}

      <div className="mt-5 text-xs font-semibold text-ink-2">Independent validation (fresh seeds, not used by the search)</div>
      {!v || !validated ? (
        <div className="mt-2">
          <Spinner label={v ? 'Validation games are running…' : 'Waiting for the search to finish…'} />
        </div>
      ) : (
        <>
          <table className="mt-2 w-full text-sm" aria-label="Validation results">
            <thead className="text-left text-xs text-ink-2">
              <tr>
                <th className="pb-1 pr-3 font-medium">Opponent</th>
                <th className="pb-1 pr-3 font-medium">Baseline v{d.deck.versionNumber}</th>
                <th className="pb-1 pr-3 font-medium">With the changes</th>
                <th className="pb-1 pr-3 font-medium">Difference (points, 95% CI)</th>
                <th className="tnum pb-1 font-medium">
                  <span className="sr-only">Difference chart, </span>
                  <span className="flex w-[180px] justify-between font-normal text-ink-3">
                    <span>−{Math.round(extent * 100)}</span>
                    <span>0</span>
                    <span>+{Math.round(extent * 100)}</span>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {v.perOpponent.map((p) => (
                <tr key={p.opponent.versionId} className="border-t border-line align-top">
                  <td className="py-2 pr-3 text-ink">
                    {p.opponent.name} {p.holdout && <Badge title="Not used by the search">held out</Badge>}
                  </td>
                  <td className="py-2 pr-3">
                    <Rate r={p.baseline} />
                  </td>
                  <td className="py-2 pr-3">
                    <Rate r={p.candidate} />
                  </td>
                  <td className="tnum py-2 pr-3 text-ink">
                    {points(p.difference.point)} <span className="text-xs text-ink-3">({pointsInterval(p.difference)})</span>
                  </td>
                  <td className="py-2">
                    <DifferenceBar d={p.difference} label={p.opponent.name} extent={extent} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-ink" data-testid="validation-summary">
            <span>
              {d.opponents.length > 1 ? 'Weighted over the optimization opponents' : `Against ${d.opponents[0]?.name ?? 'the opponent'}`}: {pct(v.baselineScore)} → {pct(v.candidateScore)}, {points(v.difference.point)} points (95% CI{' '}
              {pointsInterval(v.difference)})
            </span>
            <VerdictBadge verdict={v.verdict} />
          </div>
          {v.holdoutDifference && (
            <div className="mt-1 text-sm text-ink-2">
              Held-out opponents: {points(v.holdoutDifference.point)} points (95% CI {pointsInterval(v.holdoutDifference)})
            </div>
          )}
          {v.verdict === 'inconclusive' && (
            <p className="mt-2 text-xs text-ink-3">
              “Not conclusive” means the interval includes zero: the change may help, hurt or do nothing; more validation games would narrow it.
            </p>
          )}
        </>
      )}

      {rec.rationale.length > 0 && (
        <>
          <div className="mt-5 text-xs font-semibold text-ink-2">Why these changes were proposed and kept</div>
          <ul className="mt-1 space-y-0.5 text-sm text-ink-2">
            {rec.rationale.map((r, i) => (
              <li key={i} className={r.startsWith('  ') ? 'pl-4 text-xs' : ''}>
                {r.trim()}
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {rec.savedVersionId || saved ? (
          <>
            <Badge tone="good">Saved{saved ? ` as v${saved.versionNumber}` : ''}</Badge>
            <Button size="sm" onClick={() => navigate({ name: 'deck', deckId: d.deck.deckId, ...(rec.savedVersionId ? { versionId: rec.savedVersionId } : {}) })}>
              Open deck
            </Button>
          </>
        ) : (
          <Button variant="primary" disabled={!validated || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : `Save as a new version of ${d.deck.name}`}
          </Button>
        )}
        {v && (
          <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'experiment', experimentId: v.experimentId })}>
            Validation games
          </Button>
        )}
      </div>
      {newer && !rec.savedVersionId && !saved && (
        <p className="mt-2 text-xs text-warning">
          ! {d.deck.name} has a newer version (v{d.latestVersion.versionNumber}) than the one optimized (v{d.deck.versionNumber}). Saving creates a new version from v
          {d.deck.versionNumber} plus these changes.
        </p>
      )}
    </Card>
  );
}

const OUTCOME_TEXT: Record<NonNullable<OptimizationDetail['rounds'][number]['outcome']>, string> = {
  improved: 'a candidate beat the starting deck',
  plateau: 'no candidate beat the starting deck; the search stopped here',
  no_candidates: 'no substitution was possible with these constraints',
};

function RoundCard({ d, round }: { d: OptimizationDetail; round: OptimizationDetail['rounds'][number] }) {
  const stages = d.optimization.config.budget.stages;
  const reached = (e: number | null) => (e === null ? `Stage ${round.stages.length} (finalist)` : `Out after stage ${e + 1}`);
  const skipped = Object.entries(round.skipped).filter(([, n]) => n > 0);
  return (
    <Card title={`Round ${round.index + 1}${round.outcome ? ` — ${OUTCOME_TEXT[round.outcome]}` : ''}`} className="mb-5">
      <div className="mb-3 flex flex-wrap gap-2 text-xs">
        {round.stages.map((s) => (
          <button
            key={s.index}
            type="button"
            className="rounded-md border border-line px-2 py-1 text-ink-2 hover:bg-surface-2"
            onClick={() => navigate({ name: 'experiment', experimentId: s.experimentId })}
            title="Open this stage's games"
          >
            Stage {s.index + 1} of {stages.length}: {num(s.decks)} decks × {num(s.games)} games · {num(s.gamesRecorded)}/{num(s.gamesRequested)} {s.status === 'completed' ? '✓' : ''}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" aria-label={`Round ${round.index + 1} candidates`}>
          <thead className="text-left text-xs text-ink-2">
            <tr>
              <th className="pb-1 pr-3 font-medium">Change</th>
              {d.opponents.map((o) => (
                <th key={o.versionId} className="pb-1 pr-3 font-medium">
                  vs {o.name}
                </th>
              ))}
              <th className="pb-1 pr-3 font-medium">Objective</th>
              <th className="pb-1 font-medium">Reached</th>
            </tr>
          </thead>
          <tbody>
            {round.leaderboard.map((r) => {
              const winner = r.versionId === round.winnerVersionId;
              return (
                <tr key={r.versionId} className="border-t border-line align-top">
                  <td className="py-1.5 pr-3">
                    <div className={r.substitution ? 'text-ink' : 'italic text-ink-2'}>
                      {r.substitution ? formatSubstitution(r.substitution) : 'Starting deck (reference)'} {winner && <Badge tone="good">kept</Badge>}
                    </div>
                    {r.reasons.length > 0 && (
                      <details className="text-xs text-ink-3">
                        <summary className="cursor-pointer">why proposed</summary>
                        {r.reasons.map((x, i) => (
                          <div key={i}>{x}</div>
                        ))}
                      </details>
                    )}
                  </td>
                  {d.opponents.map((o) => {
                    const p = r.perOpponent.find((x) => x.opponentId === o.versionId);
                    return (
                      <td key={o.versionId} className="tnum py-1.5 pr-3">
                        {p && p.decisive > 0 ? (
                          <>
                            <span className="text-ink">{pct(p.winRate.point, 0)}</span> <span className="text-xs text-ink-3">{ci(p.winRate, 0)}</span>
                            <div className="text-[11px] text-ink-3">{num(p.decisive)} decisive</div>
                          </>
                        ) : (
                          <span className="text-ink-3">—</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="tnum py-1.5 pr-3 text-ink">
                    {pct(r.score)}
                    {!r.meetsMinimum && <div className="text-[11px] text-warning">! below the minimum</div>}
                  </td>
                  <td className="py-1.5 text-xs text-ink-2">{r.substitution ? reached(r.eliminatedAfterStage) : 'every stage'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 text-xs text-ink-3">
        {num(round.generated)} substitutions were possible
        {skipped.length > 0 && <> ({skipped.map(([k, n]) => `${num(n)} ruled out: ${k.replace(/_/g, ' ')}`).join('; ')})</>}. Win rates count decisive games only; small samples have wide
        intervals, which is why later stages play more games.
      </div>
      {round.rejected.length > 0 && (
        <details className="mt-2 text-xs text-ink-2">
          <summary className="cursor-pointer">{round.rejected.length} candidate(s) rejected by Forge's deck validation</summary>
          <ul className="mt-1 space-y-0.5">
            {round.rejected.map((r, i) => (
              <li key={i}>
                {formatSubstitution(r.substitution)}: {r.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

export function OptimizationPage({ optimizationId }: { optimizationId: string }) {
  const q = useQuery({ queryKey: keys.optimization(optimizationId), queryFn: () => api.optimizer.get({ optimizationId }) });
  const live = useOptimizerProgress((s) => s.byId[optimizationId]);
  const [error, setError] = useState<string | null>(null);
  const start = useMutation({ mutationFn: () => api.optimizer.start({ optimizationId }), onError: (e) => setError(errorMessage(e)), onSuccess: () => void q.refetch() });
  const cancel = useMutation({ mutationFn: () => api.optimizer.cancel({ optimizationId }), onError: (e) => setError(errorMessage(e)) });
  if (q.isLoading) return <Spinner label="Loading…" />;
  if (q.isError || !q.data) return <Banner tone="critical">{errorMessage(q.error)}</Banner>;
  const d = q.data;
  const progress = live ?? d.progress;
  const status = live?.status ?? d.optimization.status;
  const running = status === 'running';
  const recorded = Math.max(d.gamesRecorded, progress?.gamesRecorded ?? 0);
  const cfg = d.optimization.config;
  return (
    <>
      <PageHeader
        title={d.optimization.name}
        subtitle={
          <>
            {d.deck.name} v{d.deck.versionNumber} against {d.opponents.map((o) => `${o.name}${o.weight !== 1 ? ` (×${o.weight})` : ''}`).join(', ')}
            {d.holdouts.length > 0 && <> · held out: {d.holdouts.map((h) => h.name).join(', ')}</>}
          </>
        }
        actions={
          <>
            <ExperimentStatusBadge status={status} />
            {running ? (
              <Button variant="danger" onClick={() => cancel.mutate()}>
                Cancel
              </Button>
            ) : (
              status !== 'completed' && (
                <Button variant="primary" onClick={() => start.mutate()}>
                  Resume
                </Button>
              )
            )}
          </>
        }
      />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {d.optimization.error && status === 'failed' && <Banner tone="critical">{d.optimization.error}</Banner>}

      <Card className="mb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <div className="text-ink">{running ? (progress?.phase ?? 'Starting…') : status === 'completed' ? 'Finished' : `Stopped (${status}); Resume continues where it stopped.`}</div>
          <div className="tnum text-ink-2">
            {num(recorded)} games played · up to {num(d.planned.total)}
            {running && progress?.gamesPerMinute ? ` · ${num(progress.gamesPerMinute, 1)} games/min` : ''}
          </div>
        </div>
        <div className="mt-2">
          <ProgressBar value={recorded} max={d.planned.total} label="Games played" />
        </div>
        <div className="mt-1 text-xs text-ink-3">The total is an upper bound: rounds stop early when no candidate beats the current deck.</div>
      </Card>

      {d.recommendation && <Recommendation d={d} />}
      {!d.recommendation && status === 'completed' && (
        <Banner tone="info">
          No substitution beat the starting deck on the search games, so there is nothing to recommend. Widening the constraints (colors, collection, role matching) or adding
          games per stage lets the search consider more.
        </Banner>
      )}

      {d.baseline && (
        <Card title={`Baseline: ${d.deck.name} v${d.deck.versionNumber}`} className="mb-5" actions={<Button size="sm" variant="ghost" onClick={() => navigate({ name: 'experiment', experimentId: d.baseline!.experimentId })}>Games</Button>}>
          <div className="flex flex-wrap gap-6">
            {d.baseline.perOpponent.map((p) => (
              <div key={p.opponentId}>
                <div className="text-xs text-ink-2">vs {d.opponents.find((o) => o.versionId === p.opponentId)?.name}</div>
                <Rate r={p} />
              </div>
            ))}
          </div>
          <div className="mt-2 text-xs text-ink-3">The baseline's card observations decide which cuts are tried first; they are correlations, not causes.</div>
        </Card>
      )}

      {d.rounds.map((r) => (
        <RoundCard key={r.index} d={d} round={r} />
      ))}

      <Card title="Reproducibility">
        <dl className="grid gap-x-6 gap-y-1 text-sm md:grid-cols-2">
          <dt className="text-ink-2">Seed</dt>
          <dd className="tnum text-ink">{cfg.baseSeed}</dd>
          <dt className="text-ink-2">Forge commit</dt>
          <dd className="text-ink">{d.engineCommits.map((c) => c.slice(0, 12)).join(', ') || '—'}</dd>
          <dt className="text-ink-2">New cards from</dt>
          <dd className="text-ink">
            {cfg.collection === 'any' ? 'any card Forge supports' : cfg.collection === 'owned' ? 'copies owned' : 'copies owned and not used by other decks'}
            {cfg.basicLandsUnlimited ? '; basic lands unlimited' : ''}
          </dd>
          <dt className="text-ink-2">Constraints</dt>
          <dd className="text-ink">
            lands {cfg.constraints.minLands}–{cfg.constraints.maxLands}; colors {cfg.constraints.allowedColors || 'colorless only'}; {cfg.constraints.roleMatching.replace('_', ' ')}
            {cfg.constraints.locked.length > 0 && `; locked: ${cfg.constraints.locked.join(', ')}`}
            {cfg.constraints.excluded.length > 0 && `; never add: ${cfg.constraints.excluded.join(', ')}`}
            {cfg.constraints.preferredSets && `; sets: ${cfg.constraints.preferredSets.join(', ')}`}
          </dd>
          <dt className="text-ink-2">Budget</dt>
          <dd className="text-ink">
            baseline {cfg.budget.baselineGames}; {cfg.budget.stages.map((s) => `${s.candidates}×${s.games}`).join(' → ')}; validation {cfg.budget.validationGames}; up to {cfg.maxSubstitutions}{' '}
            round(s){(cfg.constraints.maxCopies ?? 1) > 1 && ` of up to ${cfg.constraints.maxCopies} copies`}
            {cfg.constraints.useSideboard && '; sideboard swaps'}
          </dd>
          <dt className="text-ink-2">Objective</dt>
          <dd className="text-ink">
            {cfg.objective === 'weighted' ? 'average win rate by importance' : 'worst matchup'}
            {cfg.minimumWinRate !== null && `; minimum ${pct(cfg.minimumWinRate, 0)} per opponent`}
          </dd>
          <dt className="text-ink-2">Created</dt>
          <dd className="text-ink">{when(d.optimization.createdAt)}</dd>
        </dl>
      </Card>
    </>
  );
}
