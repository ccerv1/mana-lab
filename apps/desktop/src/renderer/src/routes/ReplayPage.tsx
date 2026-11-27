import { gameReport, readableLog } from '@mana-lab/analytics';
import type { CardInstanceView } from '@mana-lab/domain';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { ReplayData } from '../../../shared/api';
import { Inspector, StackPanel, TurnBar } from '../components/battlefield/Battlefield';
import { Battlezone, HandRow, PlayerSummary, type BoardHandlers } from '../components/battlefield/PlayerArea';
import { baseLayout, Chart, cssVar } from '../components/Chart';
import { Banner, Button, cx, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage } from '../lib/format';
import { formatEvent, lossReasonText, offeredOptions, STEP_LABELS, currentStepKey, type LogLine } from '../lib/play';
import { useRouter } from '../lib/router';

const NO_OPTIONS = offeredOptions(null);

function LifeChart({ data, report, at }: { data: ReplayData; report: ReturnType<typeof gameReport>; at: number }) {
  const { traces, layout } = useMemo(() => {
    const colors = [cssVar('--deck-a'), cssVar('--deck-b')];
    const traces = data.seats.map((s, i) => ({
      type: 'scatter',
      mode: 'lines',
      line: { shape: 'hv', width: 2, color: colors[i] },
      name: s.name,
      x: report.life.map((p) => p.sequence),
      y: report.life.map((p) => p.life[s.playerId] ?? null),
      text: report.life.map((p) => `Turn ${p.turn}`),
      hovertemplate: `${s.name}: %{y} life<br>%{text}<extra></extra>`,
    }));
    // Tick at the first event of each turn.
    const firsts = new Map<number, number>();
    for (const e of data.log.events) if (e.type === 'turn_started' && !firsts.has(e.turn)) firsts.set(e.turn, e.sequence);
    const ticks = [...firsts.entries()].filter((_, i, arr) => arr.length <= 12 || i % Math.ceil(arr.length / 12) === 0);
    const layout = baseLayout({
      margin: { l: 32, r: 8, t: 28, b: 32 },
      xaxis: { ...(baseLayout().xaxis as object), tickvals: ticks.map(([, s]) => s), ticktext: ticks.map(([t]) => `T${t}`) },
      yaxis: { ...(baseLayout().yaxis as object), rangemode: 'tozero' },
      shapes: [{ type: 'line', x0: at, x1: at, yref: 'paper', y0: 0, y1: 1, line: { color: cssVar('--ink-3'), width: 1, dash: 'dot' } }],
    });
    return { traces, layout };
  }, [data, report, at]);
  return <Chart data={traces} layout={layout} height={190} label={`Life totals over the game: ${data.seats.map((s) => `${s.name} ends at ${report.life.at(-1)?.life[s.playerId] ?? '?'}`).join(', ')}`} />;
}

export function ReplayPage({ kind, id }: { kind: 'played' | 'simulation'; id: string }) {
  const q = useQuery({ queryKey: ['replay', kind, id], queryFn: () => api.replay.get({ kind, id }), staleTime: Infinity });
  const back = useRouter((s) => s.back);
  if (q.isLoading) return <Spinner label="Loading replay…" />;
  if (q.error) return <Banner tone="critical">{errorMessage(q.error)}</Banner>;
  if (!q.data || q.data.log.snapshots.length === 0) {
    return (
      <div className="p-6">
        <Banner tone="warning">No replay was recorded for this game.</Banner>
        <Button className="mt-3" onClick={back}>
          Back
        </Button>
      </div>
    );
  }
  return <Replay data={q.data} />;
}

function Replay({ data }: { data: ReplayData }) {
  const back = useRouter((s) => s.back);
  const snaps = data.log.snapshots;
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [delay, setDelay] = useState(700);
  const [tab, setTab] = useState<'report' | 'log'>('report');
  const [showMinor, setShowMinor] = useState(false);
  const [inspected, setInspected] = useState<CardInstanceView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const snap = snaps[Math.min(i, snaps.length - 1)]!;
  const state = snap.state;

  useEffect(() => {
    if (!playing) return;
    if (i >= snaps.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setI((x) => Math.min(snaps.length - 1, x + 1)), delay);
    return () => clearTimeout(t);
  }, [playing, i, delay, snaps.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT' || (e.target as HTMLElement | null)?.tagName === 'SELECT') return;
      if (e.key === 'ArrowRight') setI((x) => Math.min(snaps.length - 1, x + 1));
      else if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1));
      else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snaps.length]);

  const names = useMemo(() => {
    const m: Record<string, string> = {};
    for (const s of snaps) for (const p of s.state.players) for (const z of [p.battlefield, p.graveyard, p.exile, p.hand ?? []]) for (const c of z) if (c.visible && c.name) m[c.instanceId] = c.name;
    for (const e of data.log.events) if (e.sourceCardInstanceId && typeof e.payload.cardName === 'string') m[e.sourceCardInstanceId] = e.payload.cardName;
    return m;
  }, [snaps, data.log.events]);
  const seatOf = (pid: string | null | undefined) => data.seats.find((s) => s.playerId === pid);
  const playerName = (pid: string | null | undefined) => (pid ? (seatOf(pid)?.name ?? state.players.find((p) => p.id === pid)?.name ?? 'Player') : 'Player');
  const cardName = (cid: string | null | undefined) => (cid ? (cid.startsWith('p') ? playerName(cid) : (names[cid] ?? 'a card')) : 'a card');
  const report = useMemo(() => gameReport(data.log, data.seats.map((s) => s.playerId)), [data]);
  const lines = useMemo(
    () =>
      data.log.events
        .filter((e) => e.sequence <= snap.afterSequence)
        .map((e) => formatEvent(e, playerName, cardName))
        .filter((l): l is LogLine => !!l && (showMinor || l.kind !== 'minor')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, snap.afterSequence, showMinor, names],
  );
  const jumpToSequence = (seq: number) => {
    const idx = snaps.findIndex((s) => s.afterSequence >= seq);
    setI(idx < 0 ? snaps.length - 1 : idx);
    setPlaying(false);
  };
  const turns = useMemo(() => {
    const m = new Map<number, number>();
    snaps.forEach((s, idx) => {
      if (!m.has(s.state.turn)) m.set(s.state.turn, idx);
    });
    return [...m.entries()];
  }, [snaps]);

  const h: BoardHandlers = { offered: NO_OPTIONS, act: () => undefined, inspect: setInspected };
  // Seat 0 at the bottom; in a game played against the AI, the human's seat.
  const bottomSeat = data.seats.find((s) => s.controller === 'human')?.seat ?? 0;
  const me = state.players.find((p) => p.id === data.seats[bottomSeat]?.playerId) ?? state.players[0]!;
  const opp = state.players.find((p) => p.id !== me.id) ?? state.players[1]!;
  const winner = data.outcome.winnerSeat !== null ? data.seats[data.outcome.winnerSeat] : null;
  const loser = winner ? data.seats.find((s) => s.seat !== winner.seat) : null;
  const stepLabel = STEP_LABELS.find((x) => x.step === currentStepKey(state))?.label ?? state.step ?? '';
  const exportLog = async () => {
    const header = `${data.title}\n${data.seats.map((s) => `${s.name}: ${s.deckName} v${s.versionNumber}`).join('\n')}\nForge ${data.engineCommit}\nResult: ${
      winner ? `${winner.name} won` : data.outcome.outcome
    }${data.outcome.turns ? ` in ${data.outcome.turns} turns` : ''}\n\n`;
    const text = header + readableLog(data.log.events, (e) => formatEvent(e, playerName, cardName));
    const r = await api.replay.exportText({ fileName: `${data.title} replay`, text });
    if (r.saved) setNotice(`Saved ${r.path}`);
  };

  return (
    <div className="flex h-full min-h-0" data-testid="replay">
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={back}>
              ← Back
            </Button>
            <span className="font-medium text-ink">{data.title}</span>
            <span className="text-ink-3">{data.perspective === 'player' ? 'as seen by the player: the opponent’s hand stays hidden' : 'both hands shown'}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void exportLog()}>
            Export log…
          </Button>
        </div>
        {notice && (
          <Banner tone="good" onClose={() => setNotice(null)}>
            {notice}
          </Banner>
        )}
        <div className="px-3 pt-2">
          <PlayerSummary player={opp} label={seatOf(opp.id)?.controller === 'ai' ? 'Forge AI' : 'Player'} active={state.activePlayerId === opp.id} priority={false} onOpenZone={() => undefined} testId="replay-top" />
          <div className="mt-1">
            <HandRow cards={opp.hand ?? opp.revealedHand} handSize={opp.handSize} h={h} hidden={!opp.hand} />
          </div>
          <Battlezone player={opp} h={h} mirrored attackLabels={new Map()} />
        </div>
        <TurnBar state={state} name={playerName} />
        <div className="px-3 pb-3">
          <Battlezone player={me} h={h} mirrored={false} attackLabels={new Map()} />
          <PlayerSummary player={me} label={seatOf(me.id)?.controller === 'human' ? 'You' : 'Forge AI'} active={state.activePlayerId === me.id} priority={false} onOpenZone={() => undefined} testId="replay-bottom" />
          <div className="mt-2">
            <HandRow cards={me.hand} handSize={me.handSize} h={h} hidden={!me.hand} />
          </div>
        </div>
        <div className="sticky bottom-0 mt-auto flex flex-wrap items-center gap-2 border-t border-line bg-surface px-3 py-2 text-xs" aria-label="Replay controls">
          <Button size="sm" variant="ghost" aria-label="First step" onClick={() => setI(0)}>
            ⏮
          </Button>
          <Button size="sm" variant="ghost" aria-label="Previous step" onClick={() => setI((x) => Math.max(0, x - 1))}>
            ◀
          </Button>
          <Button size="sm" variant="primary" aria-label={playing ? 'Pause' : 'Play'} data-testid="replay-play" onClick={() => setPlaying((p) => !p)}>
            {playing ? 'Pause' : 'Play'}
          </Button>
          <Button size="sm" variant="ghost" aria-label="Next step" data-testid="replay-next" onClick={() => setI((x) => Math.min(snaps.length - 1, x + 1))}>
            ▶
          </Button>
          <Button size="sm" variant="ghost" aria-label="Last step" onClick={() => setI(snaps.length - 1)}>
            ⏭
          </Button>
          <input aria-label="Position" type="range" min={0} max={snaps.length - 1} value={i} onChange={(e) => setI(Number(e.target.value))} className="min-w-40 flex-1" />
          <span className="tnum w-36 text-ink-2" data-testid="replay-position">
            Turn {state.turn} · {stepLabel} ({i + 1}/{snaps.length})
          </span>
          <select aria-label="Jump to turn" className="h-7 rounded border border-line-strong bg-surface-2 px-1 text-xs" value="" onChange={(e) => setI(Number(e.target.value))}>
            <option value="">Jump to turn…</option>
            {turns.map(([t, idx]) => (
              <option key={t} value={idx}>
                Turn {t}
              </option>
            ))}
          </select>
          <select aria-label="Speed" className="h-7 rounded border border-line-strong bg-surface-2 px-1 text-xs" value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
            <option value={1500}>Slow</option>
            <option value={700}>Normal</option>
            <option value={250}>Fast</option>
          </select>
        </div>
      </div>

      <aside className="flex w-[360px] shrink-0 flex-col gap-3 overflow-hidden border-l border-line bg-surface p-3" aria-label="Replay panel">
        <div role="tablist" className="-mx-3 -mt-3 flex border-b border-line px-1">
          {(['report', 'log'] as const).map((t) => (
            <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)} className={cx('border-b-2 px-3 py-2 text-sm', tab === t ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-2')}>
              {t === 'report' ? 'Why it ended this way' : 'Log'}
            </button>
          ))}
        </div>
        {tab === 'report' ? (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-xs" data-testid="replay-report">
            <p className="text-sm text-ink">
              {winner ? (
                <>
                  <strong>{winner.name}</strong> won{data.outcome.turns ? ` on turn ${data.outcome.turns}` : ''}
                  {loser ? `. ${loser.name}: ${lossReasonText(data.outcome.reason) ?? 'lost'}` : ''}.
                </>
              ) : (
                <>Result: {data.outcome.outcome}{data.outcome.turns ? ` after ${data.outcome.turns} turns` : ''}.</>
              )}{' '}
              {report.firstPlayerId ? `${playerName(report.firstPlayerId)} played first.` : ''}
            </p>
            <LifeChart data={data} report={report} at={snap.afterSequence} />
            <div>
              <div className="mb-1 font-semibold text-ink-2">Biggest life swings</div>
              <ul className="space-y-1">
                {report.keyMoments.map((m) => (
                  <li key={`${m.turn}-${m.playerId}`}>
                    <button type="button" className="w-full rounded px-1 py-0.5 text-left hover:bg-surface-3" onClick={() => jumpToSequence(m.sequence)}>
                      <span className="text-ink-3">Turn {m.turn}: </span>
                      <span className="text-ink">
                        {playerName(m.playerId)} {m.change < 0 ? 'lost' : 'gained'} {Math.abs(m.change)} life
                      </span>
                      {m.sources.length > 0 && <span className="text-ink-2"> ({m.sources.join(', ')})</span>}
                    </button>
                  </li>
                ))}
                {report.keyMoments.length === 0 && <li className="text-ink-3">No life changed.</li>}
              </ul>
            </div>
            <div>
              <div className="mb-1 font-semibold text-ink-2">Damage taken, by source</div>
              {data.seats.map((s) => (
                <div key={s.playerId} className="mb-1">
                  <div className="text-ink">{s.name}</div>
                  <div className="text-ink-2">
                    {(report.damageTaken[s.playerId] ?? []).slice(0, 5).map((d) => `${d.source} ${d.amount}`).join(' · ') || 'none'}
                  </div>
                </div>
              ))}
            </div>
            <table className="w-full" aria-label="Game counts">
              <thead className="text-ink-3">
                <tr>
                  <th className="text-left font-normal" />
                  {data.seats.map((s) => (
                    <th key={s.playerId} className="text-right font-normal">
                      {s.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-ink">
                {(
                  [
                    ['Spells cast', report.spellsCast],
                    ['Lands played', report.landsPlayed],
                    ['Cards drawn', report.cardsDrawn],
                    ['Mulligans', report.mulligans],
                  ] as const
                ).map(([label, m]) => (
                  <tr key={label}>
                    <td className="text-ink-2">{label}</td>
                    {data.seats.map((s) => (
                      <td key={s.playerId} className="tnum text-right">
                        {m[s.playerId] ?? 0}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-ink-3">Everything here is counted from the engine’s event log; it does not guess the AI’s reasoning.</p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <label className="mb-1 flex items-center gap-1 self-end text-[11px] text-ink-3">
              <input type="checkbox" checked={showMinor} onChange={() => setShowMinor((v) => !v)} /> details
            </label>
            <ol className="min-h-0 flex-1 space-y-0.5 overflow-y-auto text-xs" data-testid="replay-log">
              {lines.map((l) => (
                <li key={l.sequence}>
                  <button type="button" onClick={() => jumpToSequence(l.sequence)} className={cx('w-full text-left hover:underline', l.kind === 'turn' ? 'mt-1.5 font-semibold text-ink' : l.kind === 'minor' ? 'text-ink-3' : 'text-ink')}>
                    {l.text}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="border-t border-line pt-2">
          <StackPanel state={state} h={h} name={(x) => (x?.startsWith('p') ? playerName(x) : cardName(x))} />
        </div>
        <div className="border-t border-line pt-2">
          <Inspector card={inspected} owner={playerName} />
        </div>
        <div className="text-[10px] text-ink-3">← → step · Space play/pause · Forge {data.engineCommit.slice(0, 10)}</div>
      </aside>
    </div>
  );
}
