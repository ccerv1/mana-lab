import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { matchupMatrix } from '@mana-lab/analytics';
import type { CardPerformance, MatchupReport, SimulationOutcome } from '../../../shared/api';
import { baseLayout, Chart } from '../components/Chart';
import { DeckSwatch, ExperimentStatusBadge, OUTCOME_LABEL, OutcomeBadge } from '../components/status';
import { Badge, Banner, Button, Card, inputClass, Modal, PageHeader, ProgressBar, Spinner, Stat, cx } from '../components/ui';
import { api } from '../lib/api';
import { useProgress } from '../lib/events';
import { ci, duration, errorMessage, isNum, num, pct, when } from '../lib/format';
import { keys, queryClient, useExperiment, useLookup } from '../lib/queries';
import { navigate } from '../lib/router';

const PAGE = 50;

function OutcomeBreakdown({ m }: { m: MatchupReport }) {
  const o = m.summary.outcomes;
  const rows: Array<{ key: string; label: string; value: number; note?: string; tone?: 'warning' | 'critical' }> = [
    { key: 'a', label: `${m.deckA.name} wins`, value: m.summary.winsA },
    { key: 'b', label: `${m.deckB.name} wins`, value: m.summary.winsB },
    { key: 'draw', label: 'Draws', value: o.draw, note: 'excluded from win rate' },
    { key: 'turn_limit', label: 'Turn limit reached', value: o.turn_limit, note: 'excluded' },
    { key: 'timeout', label: 'Timeouts', value: o.timeout, note: 'excluded — not losses', tone: 'warning' },
    { key: 'error', label: 'Engine errors', value: o.error, note: 'excluded — not losses', tone: 'critical' },
  ];
  return (
    <table className="w-full text-sm">
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.key}>
            <td className="py-1.5 text-ink">
              <span className="inline-flex items-center gap-2">
                {r.key === 'a' && <DeckSwatch seat={0} />}
                {r.key === 'b' && <DeckSwatch seat={1} />}
                {r.tone && r.value > 0 ? <Badge tone={r.tone}>{r.label}</Badge> : r.label}
              </span>
            </td>
            <td className="tnum py-1.5 text-right font-medium text-ink">{num(r.value)}</td>
            <td className="py-1.5 pl-3 text-xs text-ink-3">{r.note ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function GameLengthChart({ m }: { m: MatchupReport }) {
  const rows = m.summary.decisiveTurns;
  const { data, layout } = useMemo(() => {
    // Plotly cannot read CSS variables; resolve the theme tokens once per render of new data.
    const css = getComputedStyle(document.documentElement);
    const color = (v: string) => css.getPropertyValue(v).trim();
    const series = (seat: 0 | 1) => {
      const deck = seat === 0 ? m.deckA.name : m.deckB.name;
      return {
        type: 'bar',
        name: `${deck} won`,
        x: rows.map((r) => r.turns),
        y: rows.map((r) => (seat === 0 ? r.winsA : r.winsB)),
        // 1px surface ring keeps stacked segments visually separate.
        marker: { color: color(seat === 0 ? '--deck-a' : '--deck-b'), line: { color: color('--surface'), width: 1 } },
        hovertemplate: `Final turn %{x}: %{y} game(s) won by ${deck.replace(/[<>&]/g, '')}<extra></extra>`,
      };
    };
    const base = baseLayout();
    return {
      data: [series(0), series(1)],
      layout: baseLayout({
        barmode: 'stack',
        xaxis: { ...(base.xaxis as object), title: { text: 'Final turn (Forge counts both players\u2019 turns)' } },
        yaxis: { ...(base.yaxis as object), title: { text: 'Decisive games' } },
      }),
    };
  }, [rows, m.deckA.name, m.deckB.name]);
  if (rows.length === 0) return <div className="text-sm text-ink-2">No decisive games yet.</div>;
  return <Chart data={data} layout={layout} height={260} label="Distribution of game length in turns, stacked by winning deck" />;
}

function CardTable({ cards }: { cards: CardPerformance[] }) {
  const lookup = useLookup(cards.map((c) => c.card));
  if (cards.length === 0) return <div className="text-sm text-ink-2">No card observations yet.</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-ink-2">
          <tr className="border-b border-line">
            <th className="py-2 pr-3 font-medium">Card</th>
            <th className="py-2 pr-3 text-right font-medium" title="Share of decisive games in which at least one copy was drawn (opening hand included)">Drawn</th>
            <th className="py-2 pr-3 text-right font-medium">Opening hand</th>
            <th className="py-2 pr-3 text-right font-medium" title="Share of games in which it was cast (lands: played)">Cast / played</th>
            <th className="py-2 pr-3 text-right font-medium" title="Copies cast or played per copy drawn">Per copy drawn</th>
            <th className="py-2 pr-3 text-right font-medium" title="Cast spells that resolved (countered or fizzled ones did not)">Resolved</th>
            <th className="py-2 pr-3 text-right font-medium" title="Mean turn of the casts; Forge counts both players' turns">Cast turn</th>
            <th className="py-2 pr-3 text-right font-medium" title="Damage to the opponent / to the opponent's creatures per game drawn, while you controlled the card">Damage / game</th>
            <th className="py-2 pr-3 text-right font-medium" title="Copies still in hand at the end, per game drawn">Left in hand</th>
            <th className="py-2 pr-3 text-right font-medium">Win % when drawn</th>
            <th className="py-2 text-right font-medium">Win % when not drawn</th>
          </tr>
        </thead>
        <tbody className="tnum divide-y divide-line">
          {cards.map((c) => (
            <tr key={c.card}>
              <td className="py-1.5 pr-3 text-ink">
                {c.card}{' '}
                {lookup.data?.[c.card]?.aiPlayable === false && (
                  <Badge tone="warning" title="Forge marks this card as one its AI cannot play well; its numbers say more about the AI than the card">
                    AI-limited
                  </Badge>
                )}
              </td>
              <td className="py-1.5 pr-3 text-right text-ink-2">{pct(c.drawFrequency, 0)}</td>
              <td className="py-1.5 pr-3 text-right text-ink-2">{pct(c.openingHandFrequency, 0)}</td>
              <td className="py-1.5 pr-3 text-right text-ink-2">{pct(c.castFrequency, 0)}</td>
              <td className={cx('py-1.5 pr-3 text-right', c.copiesDrawn > 0 && c.castConversion === 0 ? 'text-warning' : 'text-ink-2')}>
                {Number.isFinite(c.castConversion) ? c.castConversion.toFixed(2) : '—'}
              </td>
              <td className="py-1.5 pr-3 text-right text-ink-2">{pct(c.resolutionRate, 0)}</td>
              <td className="py-1.5 pr-3 text-right text-ink-2">{num(c.averageCastTurn, 1)}</td>
              <td className="py-1.5 pr-3 text-right text-ink-2">
                {isNum(c.damageToPlayersPerGame) ? `${num(c.damageToPlayersPerGame, 1)} / ${num(c.damageToCreaturesPerGame, 1)}` : '—'}
              </td>
              <td className="py-1.5 pr-3 text-right text-ink-2">{num(c.unusedPerGame, 2)}</td>
              <td className="py-1.5 pr-3 text-right text-ink" title={`95% CI ${ci(c.winRateWhenDrawn)} · ${c.gamesDrawn} games`}>
                {pct(c.winRateWhenDrawn.point, 0)}
              </td>
              <td className="py-1.5 text-right text-ink-2" title={`95% CI ${ci(c.winRateWhenNotDrawn)} · ${c.games - c.gamesDrawn} games`}>
                {pct(c.winRateWhenNotDrawn.point, 0)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GameLog({ experimentId, m }: { experimentId: string; m: MatchupReport }) {
  const [page, setPage] = useState(0);
  const [outcome, setOutcome] = useState<Exclude<SimulationOutcome, 'cancelled'> | ''>('');
  const rows = useQuery({
    queryKey: keys.results(experimentId, page, outcome),
    queryFn: () => api.experiments.results({ experimentId, limit: PAGE, offset: page * PAGE, outcome: outcome || undefined }),
  });
  const name = (seat: number | null) => (seat === 0 ? m.deckA.name : seat === 1 ? m.deckB.name : '—');
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <select
          aria-label="Filter games by outcome"
          className={`${inputClass} w-48`}
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value as typeof outcome);
            setPage(0);
          }}
        >
          <option value="">All outcomes</option>
          {(['win', 'draw', 'turn_limit', 'timeout', 'error'] as const).map((o) => (
            <option key={o} value={o}>
              {OUTCOME_LABEL[o]}
            </option>
          ))}
        </select>
        <div className="flex-1" />
        <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <span className="text-xs text-ink-2">Page {page + 1}</span>
        <Button size="sm" variant="ghost" disabled={(rows.data?.length ?? 0) < PAGE} onClick={() => setPage(page + 1)}>
          Next
        </Button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-2">
            <tr className="border-b border-line">
              <th className="py-2 pr-3 font-medium">#</th>
              <th className="py-2 pr-3 font-medium">On the play</th>
              <th className="py-2 pr-3 font-medium">Outcome</th>
              <th className="py-2 pr-3 font-medium">Winner</th>
              <th className="py-2 pr-3 text-right font-medium">Turns</th>
              <th className="py-2 pr-3 text-right font-medium">Life A / B</th>
              <th className="py-2 pr-3 text-right font-medium">Mulligans A / B</th>
              <th className="py-2 pr-3 text-right font-medium">Time</th>
              <th className="py-2 pr-3 font-medium">Seed</th>
              <th className="py-2 font-medium">
                <span className="sr-only">Replay</span>
              </th>
            </tr>
          </thead>
          <tbody className="tnum divide-y divide-line">
            {(rows.data ?? []).map((r) => (
              <tr key={`${r.matchupId}-${r.gameIndex}`} title={r.error ?? r.winCondition ?? undefined}>
                <td className="py-1.5 pr-3 text-ink-2">{r.gameIndex + 1}</td>
                <td className="py-1.5 pr-3 text-ink-2">{name(r.startingSeat)}</td>
                <td className="py-1.5 pr-3">
                  <OutcomeBadge outcome={r.outcome} />
                </td>
                <td className="py-1.5 pr-3 text-ink">{r.outcome === 'win' ? name(r.winnerSeat) : '—'}</td>
                <td className="py-1.5 pr-3 text-right text-ink-2">{r.turns}</td>
                <td className="py-1.5 pr-3 text-right text-ink-2">
                  {r.aFinalLife ?? '—'} / {r.bFinalLife ?? '—'}
                </td>
                <td className="py-1.5 pr-3 text-right text-ink-2">
                  {r.aMulligans ?? '—'} / {r.bMulligans ?? '—'}
                </td>
                <td className="py-1.5 pr-3 text-right text-ink-2">{(r.durationMs / 1000).toFixed(1)}s</td>
                <td className="py-1.5 pr-3 font-mono text-xs text-ink-3">{r.seed ?? '—'}</td>
                <td className="py-1.5 text-right">
                  {r.hasLog ? (
                    <button type="button" className="text-xs text-accent hover:underline" onClick={() => navigate({ name: 'replay', kind: 'simulation', id: r.resultId })}>
                      Replay
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.isLoading && <Spinner />}
        {rows.data && rows.data.length === 0 && <div className="py-3 text-sm text-ink-2">No games match.</div>}
      </div>
    </div>
  );
}

/** Cell fill: gray at 50%, toward blue when the row deck wins more, red when it wins less. Text carries the number. */
function divergingFill(rate: number): string {
  // At most half color: cell text (ink) keeps 4.5:1 contrast in both themes.
  const strength = Math.round(Math.min(1, Math.abs(rate - 0.5) * 2) * 50);
  return `color-mix(in oklab, ${rate >= 0.5 ? 'var(--div-pos)' : 'var(--div-neg)'} ${strength}%, var(--div-mid))`;
}

function MatchupMatrixCard({ matchups }: { matchups: MatchupReport[] }) {
  const label = (d: MatchupReport['deckA']) => `${d.name} v${d.versionNumber}`;
  const mx = matchupMatrix(
    matchups.map((m) => ({ deckA: { id: m.deckA.versionId, name: label(m.deckA) }, deckB: { id: m.deckB.versionId, name: label(m.deckB) }, winsA: m.summary.winsA, winsB: m.summary.winsB })),
  );
  return (
    <Card title="Matchup matrix" className="mb-5">
      <div className="overflow-x-auto">
        <table className="text-xs" aria-label="Win rate of each row deck against each column deck">
          <thead>
            <tr>
              <th className="p-1.5 text-left font-normal text-ink-3">Row deck’s win rate vs →</th>
              {mx.decks.map((d) => (
                <th key={d.id} className="max-w-28 p-1.5 text-left font-medium text-ink-2">
                  {d.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mx.decks.map((row) => (
              <tr key={row.id}>
                <th className="max-w-40 p-1.5 text-left font-medium text-ink">{row.name}</th>
                {mx.decks.map((col) => {
                  const c = mx.cells[row.id]?.[col.id];
                  if (!c || c.wins + c.losses === 0) return <td key={col.id} className="p-1.5 text-center text-ink-3">{row.id === col.id ? '' : '—'}</td>;
                  return (
                    <td key={col.id} className="tnum min-w-24 rounded p-1.5 text-center text-ink" style={{ background: divergingFill(c.winRate.point) }} title={`${c.wins}–${c.losses} in decisive games`}>
                      <div className="font-semibold">{pct(c.winRate.point, 0)}</div>
                      <div className="text-[10px] text-ink">{ci(c.winRate, 0)}</div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 text-xs font-semibold text-ink-2">Standings (decisive games pooled over all matchups)</div>
      <table className="mt-1 w-full text-sm" aria-label="Standings">
        <tbody className="divide-y divide-line">
          {mx.standings.map((s, i) => (
            <tr key={s.id}>
              <td className="tnum w-6 py-1 text-ink-3">{i + 1}</td>
              <td className="py-1 text-ink">{s.name}</td>
              <td className="tnum py-1 text-right text-ink">{pct(s.winRate.point, 1)}</td>
              <td className="tnum py-1 pl-3 text-right text-xs text-ink-2">{ci(s.winRate, 1)}</td>
              <td className="tnum py-1 pl-3 text-right text-xs text-ink-3">
                {s.wins}–{s.losses}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-ink-3">Blue: the row deck wins more often; red: less often; gray: even. Brackets are 95% confidence intervals. Draws, turn limits, timeouts and errors are excluded.</p>
    </Card>
  );
}

function MatchupResults({ experimentId, m }: { experimentId: string; m: MatchupReport }) {
  const s = m.summary;
  const [tab, setTab] = useState<0 | 1>(0);
  const winRateB = { point: 1 - s.winRateA.point, low: 1 - s.winRateA.high, high: 1 - s.winRateA.low };
  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
        <Stat swatch="var(--deck-a)" label={`${m.deckA.name} v${m.deckA.versionNumber}`} value={pct(s.winRateA.point)} detail={`95% CI ${ci(s.winRateA)} · ${num(s.winsA)} of ${num(s.decisiveGames)} decisive`} />
        <Stat swatch="var(--deck-b)" label={`${m.deckB.name} v${m.deckB.versionNumber}`} value={pct(winRateB.point)} detail={`95% CI ${ci(winRateB)} · ${num(s.winsB)} of ${num(s.decisiveGames)} decisive`} />
        <Stat label={`${m.deckA.name} on the play`} value={pct(s.onThePlayA.winRate.point)} detail={`${ci(s.onThePlayA.winRate)} · ${num(s.onThePlayA.games)} games`} />
        <Stat label={`${m.deckA.name} on the draw`} value={pct(s.onTheDrawA.winRate.point)} detail={`${ci(s.onTheDrawA.winRate)} · ${num(s.onTheDrawA.games)} games`} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <Card title="Game length">
          <div className="mb-2 text-xs text-ink-2">
            Mean {num(s.turns.mean, 1)} turns · median {num(s.turns.median, 1)} over completed games · chart shows decisive games
          </div>
          <GameLengthChart m={m} />
        </Card>
        <Card title="Outcomes">
          <OutcomeBreakdown m={m} />
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-ink-2">
            <div>
              Mulligan rate A: <span className="tnum text-ink">{pct(s.mulliganRate.A, 0)}</span>
            </div>
            <div>
              Mulligan rate B: <span className="tnum text-ink">{pct(s.mulliganRate.B, 0)}</span>
            </div>
            <div>
              Avg. game: <span className="tnum text-ink">{num(s.durationMs.mean / 1000, 1)}s</span>
            </div>
            <div>
              Winner’s life: <span className="tnum text-ink">{num(s.averageFinalLifeOfWinner, 1)}</span>
            </div>
          </div>
        </Card>
      </div>

      <Card
        title="Card performance"
        actions={
          <div className="flex gap-1">
            {([0, 1] as const).map((seat) => (
              <Button key={seat} size="sm" variant={tab === seat ? 'primary' : 'ghost'} onClick={() => setTab(seat)}>
                <DeckSwatch seat={seat} /> {seat === 0 ? m.deckA.name : m.deckB.name}
              </Button>
            ))}
          </div>
        }
      >
        <p className="mb-3 text-xs text-ink-3">
          Correlations from decisive games, not causal effects: finishers look strong because they are cast in games already being won. A “per copy
          drawn” of 0.00 (highlighted) means Forge’s AI never cast a drawn card. Test hypotheses with deck-variant experiments.
        </p>
        <CardTable cards={tab === 0 ? m.cardsA : m.cardsB} />
      </Card>

      <Card title="Games">
        <GameLog experimentId={experimentId} m={m} />
      </Card>
    </div>
  );
}

export function ExperimentPage({ experimentId }: { experimentId: string }) {
  const live = useProgress((s) => s.byId[experimentId]);
  const running = live?.status === 'running';
  const detail = useExperiment(experimentId, running);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fail = (e: unknown) => setError(errorMessage(e));
  const cancel = useMutation({ mutationFn: () => api.experiments.cancel({ experimentId }), onError: fail });
  const resume = useMutation({ mutationFn: () => api.experiments.start({ experimentId }), onError: fail });
  const del = useMutation({
    mutationFn: () => api.experiments.delete({ experimentId }),
    onError: fail,
    onSuccess: () => {
      // The list must not show the deleted experiment from its cache.
      queryClient.removeQueries({ queryKey: keys.experiment(experimentId) });
      void queryClient.invalidateQueries({ queryKey: keys.experiments });
      navigate({ name: 'lab' });
    },
  });
  const rerun = useMutation({
    mutationFn: () => api.experiments.rerun({ experimentId }),
    onError: fail,
    onSuccess: (x) => navigate({ name: 'experiment', experimentId: x.id }),
  });
  const exportAs = useMutation({
    mutationFn: (format: 'csv' | 'json') => api.experiments.exportResults({ experimentId, format }),
    onError: fail,
    onSuccess: (r) => r.saved && setNotice(`Saved ${r.path}`),
  });

  if (detail.isLoading) return <Spinner label="Loading experiment…" />;
  if (!detail.data) return <Banner tone="critical">Experiment not found.</Banner>;
  const { experiment: e, matchups } = detail.data;
  const status = live?.status ?? e.status;
  const isRunning = status === 'running';
  const recorded = live?.recordedGames ?? matchups.reduce((n, m) => n + m.summary.totalGames, 0);
  const total = live?.totalGames ?? matchups.reduce((n, m) => n + m.gamesRequested, 0);
  const canResume = !isRunning && recorded < total && status !== 'pending';
  const cfg = e.config;

  return (
    <>
      <PageHeader
        title={e.name}
        subtitle={
          <span className="inline-flex items-center gap-2">
            <span data-testid="experiment-status" data-status={status}>
              <ExperimentStatusBadge status={status} />
            </span>{' '}
            created {when(e.createdAt)}
            {e.completedAt && ` · finished ${when(e.completedAt)}`}
          </span>
        }
        actions={
          <>
            {isRunning && (
              <Button variant="danger" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                Cancel
              </Button>
            )}
            {canResume && (
              <Button variant="primary" disabled={resume.isPending} onClick={() => resume.mutate()}>
                Resume ({num(total - recorded)} games left)
              </Button>
            )}
            {!isRunning && recorded > 0 && (
              <Button disabled={rerun.isPending} onClick={() => rerun.mutate()} title="Plays the same games again with the same deck versions, settings and seeds, then compares them game by game">
                Re-run with the same seeds
              </Button>
            )}
            <Button disabled={recorded === 0} onClick={() => exportAs.mutate('csv')}>
              Export CSV
            </Button>
            <Button disabled={recorded === 0} onClick={() => exportAs.mutate('json')}>
              Export JSON
            </Button>
            {!isRunning && (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
          </>
        }
      />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="good" onClose={() => setNotice(null)}>{notice}</Banner>}
      {e.error && !isRunning && <Banner tone="critical">{e.error}</Banner>}

      {(isRunning || recorded < total) && (
        <Card className="mb-5">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="tnum font-medium text-ink">
              {num(recorded)} of {num(total)} games recorded
            </span>
            <span className="tnum text-xs text-ink-2">
              {isRunning && live
                ? [
                    `${live.activeWorkers} worker${live.activeWorkers === 1 ? '' : 's'}`,
                    live.gamesPerMinute !== null ? `${num(live.gamesPerMinute, 1)} games/min` : null,
                    live.etaSeconds !== null ? `about ${duration(live.etaSeconds)} left` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : status === 'interrupted'
                  ? 'Interrupted when Mana Lab closed. Resume to finish.'
                  : status === 'cancelled'
                    ? 'Cancelled. Recorded games are kept.'
                    : ''}
            </span>
          </div>
          <ProgressBar value={recorded} max={total} label="Experiment progress" />
          {live?.message && <div className="mt-2 text-xs text-ink-2">{live.message}</div>}
        </Card>
      )}

      {matchups.length > 1 && <MatchupMatrixCard matchups={matchups} />}

      {matchups.map((m) => (
        <MatchupResults key={m.matchupId} experimentId={experimentId} m={m} />
      ))}

      <Card title="Reproducibility" className="mt-5">
        {detail.data.reproduction && (
          <div className="mb-4 rounded-md border border-line p-3 text-sm" data-testid="reproduction">
            <div className="text-ink">
              Re-run of{' '}
              <button type="button" className="text-accent hover:underline" onClick={() => navigate({ name: 'experiment', experimentId: detail.data!.reproduction!.originalId })}>
                {detail.data.reproduction.originalName}
              </button>
              : of {num(detail.data.reproduction.compared)} games played in both, {num(detail.data.reproduction.identical)} were identical (outcome, winner and
              length) and {num(detail.data.reproduction.sameWinner)} had the same result.
            </div>
            <div className="mt-1 text-xs text-ink-3">
              Each game uses the same seed in both runs. Seeded games repeated exactly in Mana Lab's own measurements, but Forge's AI also works within
              time budgets, so a slower or busier machine can make individual games diverge. The win rates and their intervals are what must agree.
            </div>
          </div>
        )}
        <dl className="grid gap-x-6 gap-y-2 text-xs md:grid-cols-3">
          {matchups.map((m) => (
            <div key={m.matchupId} className="md:col-span-3">
              <dt className="text-ink-3">Deck versions</dt>
              <dd className="text-ink">
                A: {m.deckA.name} v{m.deckA.versionNumber} · B: {m.deckB.name} v{m.deckB.versionNumber}
              </dd>
            </div>
          ))}
          <div>
            <dt className="text-ink-3">Forge engine</dt>
            <dd className="font-mono text-ink">
              {e.engineVersion ?? '—'} {(detail.data.engineCommits[0] ?? e.engineCommit ?? '').slice(0, 12)}
              {detail.data.engineCommits.length > 1 && <Badge tone="warning">games from {detail.data.engineCommits.length} engine builds</Badge>}
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">Base seed</dt>
            <dd className="font-mono text-ink">{cfg.baseSeed ?? '—'} (game i uses seed + i)</dd>
          </div>
          <div>
            <dt className="text-ink-3">Starting player</dt>
            <dd className="text-ink">{cfg.startingPlayer}</dd>
          </div>
          <div>
            <dt className="text-ink-3">Turn limit / time limit</dt>
            <dd className="text-ink">
              {cfg.maxTurns ?? 'none'} turns / {cfg.timeoutMs / 1000}s per game
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">AI profiles</dt>
            <dd className="text-ink">
              A: {cfg.aiProfileIds[0] || 'Default'} · B: {cfg.aiProfileIds[1] || 'Default'}
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">Workers / batch size</dt>
            <dd className="text-ink">
              {cfg.workers} / {cfg.batchSize ?? '—'}
            </dd>
          </div>
        </dl>
      </Card>

      <Modal open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete experiment?" description="All recorded games of this experiment are deleted. Deck versions are kept.">
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
            Keep
          </Button>
          <Button variant="danger" disabled={del.isPending} onClick={() => del.mutate()}>
            Delete
          </Button>
        </div>
      </Modal>
    </>
  );
}
