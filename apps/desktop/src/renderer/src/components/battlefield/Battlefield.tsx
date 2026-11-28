import type { CardInstanceView, DecisionOption, GameState, PlayerView } from '@mana-lab/domain';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FORGE_PHASES, type PlaySnapshot } from '../../../../shared/api';
import { api } from '../../lib/api';
import { duration, errorMessage } from '../../lib/format';
import { click, currentStepKey, formatEvent, lossReasonText, offeredOptions, STEP_LABELS, usePlay, type LogLine } from '../../lib/play';
import { CardImage } from '../CardImage';
import { ManaCost } from '../ManaCost';
import { Badge, Banner, Button, cx, Modal } from '../ui';
import { DecisionPanel } from './DecisionPanel';
import { CARD_DRAG_TYPE, GameCard } from './GameCard';
import { Battlezone, HandRow, PlayerSummary, type BoardHandlers } from './PlayerArea';

const PHASE_LABEL: Record<string, string> = {
  UPKEEP: 'Upkeep',
  DRAW: 'Draw',
  MAIN1: 'Main 1',
  COMBAT_BEGIN: 'Beginning of combat',
  COMBAT_DECLARE_ATTACKERS: 'Declare attackers',
  COMBAT_DECLARE_BLOCKERS: 'Declare blockers',
  COMBAT_FIRST_STRIKE_DAMAGE: 'First-strike damage',
  COMBAT_DAMAGE: 'Combat damage',
  COMBAT_END: 'End of combat',
  MAIN2: 'Main 2',
  END_OF_TURN: 'End step',
};

export function TurnBar({ state, name }: { state: GameState | null; name: (id: string | null | undefined) => string }) {
  const current = currentStepKey(state);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-line bg-surface px-3 py-1.5 text-xs" data-testid="turn-bar">
      <span className="font-semibold text-ink" data-testid="turn-number">
        Turn {state?.turn ?? '–'}
      </span>
      <span className="text-ink-2">{state?.activePlayerId ? (name(state.activePlayerId) === 'You' ? 'Your turn' : `${name(state.activePlayerId)}'s turn`) : ''}</span>
      <ol className="flex flex-wrap gap-0.5" aria-label="Phases">
        {STEP_LABELS.map((s) => (
          <li
            key={s.step}
            aria-current={current === s.step ? 'step' : undefined}
            className={cx('rounded px-1.5 py-0.5', current === s.step ? 'bg-accent-solid text-white' : 'text-ink-3')}
          >
            {s.label}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function StackPanel({ state, h, name }: { state: GameState | null; h: BoardHandlers; name: (id: string | null | undefined) => string }) {
  const items = state?.stack ?? [];
  return (
    <section aria-label="Stack" id="stack-panel" tabIndex={-1}>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-3">Stack {items.length ? `(${items.length})` : ''}</div>
      {items.length === 0 ? (
        <div className="text-xs text-ink-3">Empty</div>
      ) : (
        <ol className="space-y-1" data-testid="stack">
          {items.map((s, i) => {
            const opt = h.offered.byStack.get(s.id);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  disabled={!opt || opt.disabled}
                  onClick={() => opt && h.act(opt)}
                  title={opt?.label}
                  className={cx('w-full rounded-md border px-2 py-1 text-left text-xs', opt ? 'border-accent ring-1 ring-accent' : 'border-line', 'disabled:cursor-default')}
                >
                  <div className="text-ink">
                    <span className="text-ink-3">{i === 0 ? 'Top · ' : ''}</span>
                    {s.description ?? 'Spell or ability'}
                  </div>
                  <div className="text-[10px] text-ink-3">
                    {s.isTrigger ? 'Triggered ability' : s.isAbility ? 'Activated ability' : 'Spell'} · {name(s.controllerId)}
                    {s.targets.length ? ` · targets ${s.targets.map((t) => name(t)).join(', ')}` : ''}
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function Inspector({ card, owner }: { card: CardInstanceView | null; owner: (id: string | null | undefined) => string }) {
  if (!card) return <div className="text-xs text-ink-3">Point at a card to inspect it.</div>;
  if (!card.visible) return <div className="text-xs text-ink-3">A hidden card.</div>;
  return (
    <div className="flex gap-3" data-testid="inspector">
      <CardImage name={card.name ?? ''} setCode={card.setCode ?? null} className="w-24 shrink-0" />
      <div className="min-w-0 space-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <span className="font-semibold text-ink">{card.name}</span>
          <ManaCost cost={card.manaCost} />
        </div>
        <div className="text-ink-2">{card.typeLine}</div>
        {card.oracleText && <p className="whitespace-pre-line text-ink">{card.oracleText}</p>}
        <div className="text-ink-3">
          {card.power !== undefined && /Creature/.test(card.typeLine ?? '') ? `${card.power}/${card.toughness} · ` : ''}
          {card.controllerId ? `Controller ${owner(card.controllerId)}` : ''}
          {card.ownerId && card.ownerId !== card.controllerId ? ` · Owner ${owner(card.ownerId)}` : ''}
          {card.tapped ? ' · tapped' : ''}
        </div>
      </div>
    </div>
  );
}

function GameLog({ lines, showMinor, onToggleMinor }: { lines: LogLine[]; showMinor: boolean; onToggleMinor: () => void }) {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [lines.length]);
  return (
    <section aria-label="Game log" id="game-log" tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
      <div className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-ink-3">
        <span>Game log</span>
        <label className="flex items-center gap-1 font-normal normal-case tracking-normal">
          <input type="checkbox" checked={showMinor} onChange={onToggleMinor} /> details
        </label>
      </div>
      <ol ref={ref} tabIndex={0} aria-label="Game log" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-accent" data-testid="game-log">
        {lines.map((l) => (
          <li
            key={l.sequence}
            className={cx(
              l.kind === 'turn' && 'mt-1.5 border-t border-line pt-1 font-semibold text-ink',
              l.kind === 'minor' && 'text-ink-3',
              l.kind === 'normal' && 'text-ink',
              l.kind === 'combat' && 'text-ink',
              l.kind === 'result' && 'font-semibold text-ink',
            )}
          >
            {l.text}
          </li>
        ))}
      </ol>
    </section>
  );
}

function StopsDialog({ snapshot, open, onClose }: { snapshot: PlaySnapshot; open: boolean; onClose: () => void }) {
  const humans = snapshot.seats.filter((s) => s.controller === 'human');
  const [who, setWho] = useState(humans[0]?.playerId ?? '');
  const current = snapshot.priorityStops[who] ?? { ownTurn: [], opponentTurn: [] };
  const [own, setOwn] = useState<string[]>(current.ownTurn);
  const [opp, setOpp] = useState<string[]>(current.opponentTurn);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const c = snapshot.priorityStops[who] ?? { ownTurn: [], opponentTurn: [] };
    setOwn(c.ownTurn);
    setOpp(c.opponentTurn);
  }, [who, snapshot.priorityStops, open]);
  const toggle = (list: string[], set: (l: string[]) => void, p: string) => set(list.includes(p) ? list.filter((x) => x !== p) : [...list, p]);
  const save = async () => {
    try {
      await api.play.setStops({ playerId: who, ownTurn: own as never, opponentTurn: opp as never });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Priority stops" description="Forge gives you priority only in the checked steps; it passes automatically everywhere else. Forge still asks whenever you must decide something.">
      {humans.length > 1 && (
        <select aria-label="Player" className="mb-3 h-8 rounded-md border border-line-strong bg-surface-2 px-2 text-sm" value={who} onChange={(e) => setWho(e.target.value)}>
          {humans.map((h) => (
            <option key={h.playerId} value={h.playerId}>
              {h.name}
            </option>
          ))}
        </select>
      )}
      <div className="grid grid-cols-2 gap-4 text-sm">
        {(
          [
            ['Your turn', own, setOwn],
            ["Opponent's turn", opp, setOpp],
          ] as const
        ).map(([title, list, set]) => (
          <fieldset key={title}>
            <legend className="mb-1 text-xs font-semibold text-ink-2">{title}</legend>
            {FORGE_PHASES.map((p) => (
              <label key={p} className="flex items-center gap-2 py-0.5 text-ink">
                <input type="checkbox" checked={list.includes(p)} onChange={() => toggle(list, set, p)} />
                {PHASE_LABEL[p] ?? p}
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      {error && <div className="mt-2 text-xs text-critical">{error}</div>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => void save()}>
          Save stops
        </Button>
      </div>
    </Modal>
  );
}

function ZoneViewer({ zone, onClose, h }: { zone: { player: PlayerView; zone: 'graveyard' | 'exile' } | null; onClose: () => void; h: BoardHandlers }) {
  const cards = zone ? zone.player[zone.zone] : [];
  return (
    <Modal open={!!zone} onOpenChange={(o) => !o && onClose()} title={zone ? `${zone.player.name}: ${zone.zone === 'graveyard' ? 'Graveyard' : 'Exile'} (${cards.length})` : ''} wide>
      <div className="flex max-h-[60vh] flex-wrap gap-2 overflow-y-auto">
        {cards.length === 0 && <div className="text-sm text-ink-3">Empty.</div>}
        {[...cards].reverse().map((c) => {
          const option = h.offered.byCard.get(c.instanceId);
          return <GameCard key={c.instanceId} card={c} option={option} onAct={option ? () => h.act(option) : undefined} onInspect={() => h.inspect(c)} />;
        })}
      </div>
    </Modal>
  );
}

function GameOver({ snapshot, onClose, onRematch }: { snapshot: PlaySnapshot; onClose: () => void; onRematch: () => void }) {
  const c = snapshot.completed;
  const winner = c?.winnerSeat !== null && c?.winnerSeat !== undefined ? snapshot.seats[c.winnerSeat] : null;
  const loser = c?.players.find((p) => p.lossReason);
  const loserName = loser ? snapshot.seats.find((s) => s.playerId === loser.playerId)?.name : null;
  const humans = snapshot.seats.filter((s) => s.controller === 'human');
  const title = snapshot.error
    ? 'The game stopped'
    : !c
      ? ''
      : c.outcome === 'win'
        ? humans.length === 1
          ? winner?.controller === 'human'
            ? 'You won'
            : `${winner?.name ?? 'Forge AI'} won`
          : `${winner?.name} won`
        : c.outcome === 'draw'
          ? 'Draw'
          : c.outcome === 'cancelled'
            ? 'Game abandoned'
            : 'The game ended with an engine error';
  return (
    <div role="dialog" aria-label="Game over" data-testid="game-over" data-outcome={c?.outcome ?? 'error'} className="space-y-2 rounded-md border border-line-strong bg-surface-2 p-3">
      <div className="text-base font-semibold text-ink">{title}</div>
      {snapshot.error && <p className="text-sm text-ink-2">{snapshot.error}</p>}
      {c && c.outcome === 'win' && loserName && <p className="text-sm text-ink-2">{loserName}: {lossReasonText(loser?.lossReason ?? null)}.</p>}
      {c && (
        <p className="text-xs text-ink-3">
          {c.turns} turns · {duration(c.durationMs / 1000)}
          {c.outcome === 'cancelled' ? ' · not counted as a result' : ''}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={onRematch}>
          Play again
        </Button>
        <Button onClick={onClose}>New game</Button>
      </div>
    </div>
  );
}

/** The table. Everything shown comes from Forge's projection for this perspective. */
export function Battlefield({ snapshot, onNewGame, onRematch }: { snapshot: PlaySnapshot; onNewGame: () => void; onRematch: () => void }) {
  const names = usePlay((s) => s.names);
  const submitting = usePlay((s) => s.submitting);
  const playError = usePlay((s) => s.error);
  const setPlayError = usePlay((s) => s.setError);
  const [inspected, setInspected] = useState<CardInstanceView | null>(null);
  const [zone, setZone] = useState<{ player: PlayerView; zone: 'graveyard' | 'exile' } | null>(null);
  const [stopsOpen, setStopsOpen] = useState(false);
  const [confirm, setConfirm] = useState<'concede' | 'abandon' | null>(null);
  const [showMinor, setShowMinor] = useState(false);
  const [logOpen, setLogOpen] = useState(true);
  const [handoffTo, setHandoffTo] = useState<string | null>(null);
  const lastDecider = useRef<string | null>(null);
  const { state, decision, mode } = snapshot;
  const finished = !!snapshot.completed || !!snapshot.error;

  const seatOf = (id: string | null | undefined) => snapshot.seats.find((s) => s.playerId === id);
  const playerName = (id: string | null | undefined) => (id ? (seatOf(id)?.name ?? state?.players.find((p) => p.id === id)?.name ?? 'Player') : 'Player');
  const cardName = (id: string | null | undefined) => (id ? (id.startsWith('p') ? playerName(id) : (names[id] ?? 'a card')) : 'a card');

  // Hot-seat: cover the table whenever the deciding player changes, so hands stay private.
  useEffect(() => {
    if (mode !== 'hotseat' || !decision) return;
    if (lastDecider.current !== decision.playerId) {
      lastDecider.current = decision.playerId;
      setHandoffTo(decision.playerId);
    }
  }, [mode, decision]);

  const offered = useMemo(() => offeredOptions(decision), [decision]);
  const act = (o: DecisionOption) => decision && void click(decision, o.id);
  const dragToPlay = decision?.kind === 'priority' && decision.interaction === 'prompt' && !submitting;
  const h: BoardHandlers = { offered, act, inspect: setInspected, dragToPlay };
  const [dropActive, setDropActive] = useState(false);
  const isCardDrag = (e: React.DragEvent) => dragToPlay && e.dataTransfer.types.includes(CARD_DRAG_TYPE);
  const dropZone = {
    onDragOver: (e: React.DragEvent) => {
      if (!isCardDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropActive(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropActive(false);
    },
    onDrop: (e: React.DragEvent) => {
      setDropActive(false);
      if (!isCardDrag(e)) return;
      e.preventDefault();
      const option = offered.byCard.get(e.dataTransfer.getData(CARD_DRAG_TYPE));
      if (option && !option.disabled) act(option);
    },
  };

  // Which player is "me" at the bottom: the human (vs AI), the decider (hot-seat), seat 0 (watching).
  const humanIds = snapshot.seats.filter((s) => s.controller === 'human').map((s) => s.playerId);
  const meId = mode === 'human_vs_ai' ? humanIds[0] : mode === 'hotseat' ? (state?.perspective && humanIds.includes(state.perspective) ? state.perspective : humanIds[0]) : snapshot.seats[0]?.playerId;
  const me = state?.players.find((p) => p.id === meId) ?? null;
  const opp = state?.players.find((p) => p.id !== meId) ?? null;
  const attackLabels = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of state?.combat ?? []) if (c.attackerId && c.defenderId) m.set(c.attackerId, `→ ${c.defenderId.startsWith('p') ? playerName(c.defenderId) : cardName(c.defenderId)}`);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.combat, names]);

  const lines = useMemo(
    () => snapshot.events.map((e) => formatEvent(e, playerName, cardName)).filter((l): l is LogLine => !!l && (showMinor || l.kind !== 'minor')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapshot.events, showMinor, names],
  );

  // Keyboard shortcuts (spec 7.4). They send the same option ids as the buttons; Forge validates.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"][data-state="open"]') && e.key !== 'Escape' && e.key !== 'Enter') return;
      const d = usePlay.getState().snapshot?.decision;
      const enabled = (id: string) => d?.options.find((o) => o.id === id && !o.disabled);
      if (e.key === ' ' && !typing) {
        if (d?.interaction === 'prompt' && d.kind === 'priority' && enabled('button:ok')) {
          e.preventDefault();
          void click(d, 'button:ok');
        }
      } else if (e.key === 'Enter' && !typing) {
        const submit = document.querySelector<HTMLButtonElement>('[data-dialog-submit]:not([disabled])');
        if (submit) {
          e.preventDefault();
          submit.click();
        } else if (d?.interaction === 'prompt' && enabled('button:ok')) {
          e.preventDefault();
          void click(d, 'button:ok');
        }
      } else if (e.key === 'Escape') {
        const cancel = document.querySelector<HTMLButtonElement>('[data-dialog-cancel]');
        if (cancel) cancel.click();
        else if (d?.interaction === 'prompt' && d.kind !== 'priority' && enabled('button:cancel')) void click(d, 'button:cancel');
      } else if (!typing && (e.key === 'l' || e.key === 'L')) {
        setLogOpen((v) => !v);
      } else if (!typing && (e.key === 'g' || e.key === 'G')) {
        if (me) setZone({ player: me, zone: 'graveyard' });
      } else if (!typing && (e.key === 's' || e.key === 'S')) {
        document.getElementById('stack-panel')?.focus();
      } else if (!typing && (e.key === 'f' || e.key === 'F')) {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [me]);

  const doConcede = async () => {
    setConfirm(null);
    try {
      await api.play.concede({});
    } catch (e) {
      setPlayError(errorMessage(e));
    }
  };
  const doAbandon = async () => {
    setConfirm(null);
    try {
      await api.play.cancel();
    } catch (e) {
      setPlayError(errorMessage(e));
    }
  };

  const deciderName = decision && mode === 'hotseat' ? playerName(decision.playerId) : undefined;
  const latestMessage = snapshot.messages.at(-1);
  const latestReveal = snapshot.reveals.at(-1);
  const meSeat = seatOf(meId);
  const oppSeat = seatOf(opp?.id);

  return (
    <div className="flex h-full min-h-0" data-testid="battlefield">
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-3 py-1.5 text-xs">
          <div className="text-ink-2">
            {snapshot.seats.map((s) => `${s.name}: ${s.deckName} v${s.versionNumber}`).join('  ·  ')}
          </div>
          <div className="flex items-center gap-1">
            {mode !== 'ai_vs_ai' && (
              <Button size="sm" variant="ghost" disabled={finished} onClick={() => setStopsOpen(true)}>
                Priority stops…
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setLogOpen((v) => !v)} title="L">
              {logOpen ? 'Hide log' : 'Show log'}
            </Button>
            {mode !== 'ai_vs_ai' && (
              <Button size="sm" variant="ghost" disabled={finished} onClick={() => setConfirm('concede')}>
                Concede
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={finished} onClick={() => setConfirm('abandon')}>
              Abandon
            </Button>
          </div>
        </div>

        {opp && (
          <div className="px-3 pt-2" data-testid="opponent-area">
            <PlayerSummary
              player={opp}
              label={oppSeat?.controller === 'ai' ? 'Forge AI' : 'Opponent'}
              active={state?.activePlayerId === opp.id}
              priority={state?.priorityPlayerId === opp.id}
              option={offered.byPlayer.get(opp.id)}
              onAct={() => {
                const o = offered.byPlayer.get(opp.id);
                if (o) act(o);
              }}
              onOpenZone={(z) => setZone({ player: opp, zone: z })}
              testId="opponent"
            />
            <div className="mt-1">
              <HandRow cards={opp.hand ?? opp.revealedHand} handSize={opp.handSize} h={h} hidden={!opp.hand && !opp.revealedHand?.length} />
            </div>
            <Battlezone player={opp} h={h} mirrored attackLabels={attackLabels} />
          </div>
        )}

        <TurnBar state={state} name={playerName} />

        {me && (
          <div className="px-3 pb-3" data-testid="player-area">
            <div
              data-testid="my-battlefield"
              {...dropZone}
              className={cx('rounded-md', dropActive && 'outline-dashed outline-2 outline-offset-2 outline-accent bg-accent/5')}
            >
              <Battlezone player={me} h={h} mirrored={false} attackLabels={attackLabels} />
            </div>
            <PlayerSummary
              player={me}
              label={meSeat?.controller === 'ai' ? 'Forge AI' : mode === 'hotseat' ? 'Now playing' : 'You'}
              active={state?.activePlayerId === me.id}
              priority={state?.priorityPlayerId === me.id}
              option={offered.byPlayer.get(me.id)}
              onAct={() => {
                const o = offered.byPlayer.get(me.id);
                if (o) act(o);
              }}
              onOpenZone={(z) => setZone({ player: me, zone: z })}
              testId="player"
            />
            <div className="mt-2">
              <HandRow cards={me.hand} handSize={me.handSize} h={h} />
            </div>
          </div>
        )}
        {!state && <div className="p-6 text-sm text-ink-2">Shuffling up…</div>}
      </div>

      <aside className="flex w-[330px] shrink-0 flex-col gap-3 overflow-hidden border-l border-line bg-surface p-3" aria-label="Game panel">
        <div className="space-y-2" data-testid="prompt-panel">
          {playError && (
            <Banner tone="critical" onClose={() => setPlayError(null)}>
              {playError}
            </Banner>
          )}
          {finished ? (
            <GameOver snapshot={snapshot} onClose={onNewGame} onRematch={onRematch} />
          ) : decision ? (
            <DecisionPanel
              d={decision}
              offered={offered}
              submitting={submitting === decision.decisionId}
              onHoverOption={(o) => {
                const c = o?.cardInstanceId ? state?.players.flatMap((p) => [...p.battlefield, ...(p.hand ?? []), ...p.graveyard, ...p.exile]).find((x) => x.instanceId === o.cardInstanceId) : null;
                if (c) setInspected(c);
              }}
              onConcede={() => setConfirm('concede')}
              onAbandon={() => setConfirm('abandon')}
              {...(deciderName ? { playerName: deciderName } : {})}
            />
          ) : mode === 'ai_vs_ai' ? (
            <PlaybackControls snapshot={snapshot} />
          ) : (
            <div className="text-sm text-ink-2" data-testid="waiting">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden /> {state?.priorityPlayerId && !humanIds.includes(state.priorityPlayerId) ? 'Forge AI is thinking…' : 'Forge is resolving…'}
            </div>
          )}
          {latestMessage && !finished && Date.now() - latestMessage.at < 15_000 && (
            <div className={cx('rounded-md border px-2 py-1 text-xs', latestMessage.level === 'error' ? 'border-critical/50 text-critical' : 'border-line text-ink-2')} role="status">
              {latestMessage.title ? <strong>{latestMessage.title}: </strong> : null}
              {latestMessage.message}
            </div>
          )}
          {latestReveal && !finished && (
            <div className="rounded-md border border-line px-2 py-1 text-xs text-ink-2" role="status">
              <strong>Revealed{latestReveal.message ? ` (${latestReveal.message})` : ''}:</strong> {latestReveal.items.join(', ') || '—'}
            </div>
          )}
        </div>
        <div className="border-t border-line pt-2">
          <StackPanel state={state} h={h} name={(id) => (id?.startsWith('p') ? playerName(id) : cardName(id))} />
        </div>
        <div className="border-t border-line pt-2">
          <Inspector card={inspected} owner={playerName} />
        </div>
        {logOpen && (
          <div className="flex min-h-0 flex-1 flex-col border-t border-line pt-2">
            <GameLog lines={lines} showMinor={showMinor} onToggleMinor={() => setShowMinor((v) => !v)} />
          </div>
        )}
        <div className="text-[10px] text-ink-3">Space pass · Enter confirm · Esc cancel · L log · G graveyard · S stack · F full screen</div>
      </aside>

      <ZoneViewer zone={zone} onClose={() => setZone(null)} h={h} />
      <StopsDialog snapshot={snapshot} open={stopsOpen} onClose={() => setStopsOpen(false)} />
      <Modal
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === 'concede' ? 'Concede the game?' : 'Abandon the game?'}
        description={confirm === 'concede' ? 'Forge records the game as a loss for you.' : 'The game stops without a result; it is kept in your history as abandoned.'}
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(null)}>
            Keep playing
          </Button>
          <Button variant="danger" data-testid="confirm-end" onClick={() => void (confirm === 'concede' ? doConcede() : doAbandon())}>
            {confirm === 'concede' ? 'Concede' : 'Abandon'}
          </Button>
        </div>
      </Modal>
      {handoffTo && mode === 'hotseat' && !finished && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-page" role="dialog" aria-label="Pass the device">
          <div className="text-xl font-semibold text-ink">Pass to {playerName(handoffTo)}</div>
          <p className="max-w-sm text-center text-sm text-ink-2">The table is hidden so the other player cannot see this hand.</p>
          <Button variant="primary" autoFocus onClick={() => setHandoffTo(null)}>
            I am {playerName(handoffTo)}: show my cards
          </Button>
        </div>
      )}
    </div>
  );
}

function PlaybackControls({ snapshot }: { snapshot: PlaySnapshot }) {
  const pb = snapshot.playback ?? { paused: false, delayMs: 600 };
  const [local, setLocal] = useState(pb);
  const set = async (p: { paused?: boolean; delayMs?: number; step?: boolean }) => {
    const r = await api.play.setPlayback(p);
    setLocal(r);
  };
  return (
    <div className="space-y-2 text-sm" data-testid="playback">
      <div className="text-ink-2">Watching Forge AI play both decks.</div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void set({ paused: !local.paused })}>
          {local.paused ? 'Resume' : 'Pause'}
        </Button>
        <Button size="sm" disabled={!local.paused} onClick={() => void set({ step: true })}>
          Step
        </Button>
        <Button size="sm" onClick={() => void set({ paused: false, delayMs: 0 })}>
          Fast-forward
        </Button>
      </div>
      <label className="block text-xs text-ink-2">
        Delay between actions: {local.delayMs} ms
        <input type="range" min={0} max={3000} step={100} value={local.delayMs} onChange={(e) => void set({ delayMs: Number(e.target.value) })} className="w-full" />
      </label>
      <Badge tone="neutral">Spectator controls only change pacing, never the game</Badge>
    </div>
  );
}
