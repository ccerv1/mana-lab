import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { GameMode, InputOf, PlayedGameRow } from '../../../shared/api';
import { Battlefield } from '../components/battlefield/Battlefield';
import { Badge, Banner, Button, Card, cx, EmptyState, Field, inputClass, Modal, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { duration, errorMessage, when } from '../lib/format';
import { formatEvent, lossReasonText, usePlay } from '../lib/play';
import { useDecks, useEngine } from '../lib/queries';
import { navigate } from '../lib/router';

type StartInput = InputOf<'play:start'>;

const MODES: Array<{ mode: GameMode; label: string; detail: string }> = [
  { mode: 'human_vs_ai', label: 'Against Forge AI', detail: 'You play one deck; Forge’s AI plays the other.' },
  { mode: 'hotseat', label: 'Two players (hot-seat)', detail: 'Pass the computer between turns; each hand stays hidden.' },
  { mode: 'ai_vs_ai', label: 'Watch AI vs AI', detail: 'Forge’s AI plays both decks while you watch.' },
];

function SeatPicker({ label, value, onChange, testId }: { label: string; value: { deckId: string; versionId: string }; onChange: (v: { deckId: string; versionId: string }) => void; testId: string }) {
  const decks = useDecks();
  const versions = useQuery({ queryKey: ['deck', value.deckId], queryFn: () => api.decks.get({ deckId: value.deckId }), enabled: !!value.deckId });
  return (
    <div className="grid grid-cols-[1fr_8rem] gap-2">
      <Field label={label}>
        <select
          aria-label={label}
          data-testid={testId}
          className={inputClass}
          value={value.deckId}
          onChange={(e) => {
            const d = decks.data?.find((x) => x.id === e.target.value);
            onChange({ deckId: e.target.value, versionId: d?.latestVersion.id ?? '' });
          }}
        >
          <option value="">Choose a deck…</option>
          {(decks.data ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Version">
        <select aria-label={`${label} version`} className={inputClass} value={value.versionId} disabled={!value.deckId} onChange={(e) => onChange({ ...value, versionId: e.target.value })}>
          {(versions.data?.versions ?? []).map((v) => (
            <option key={v.id} value={v.id}>
              v{v.versionNumber}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function resultText(g: PlayedGameRow): string {
  if (g.status === 'running') return 'In progress';
  if (g.status === 'interrupted') return 'Interrupted';
  if (g.status === 'cancelled') return 'Abandoned';
  if (g.status === 'error') return 'Engine error';
  if (g.outcome === 'draw') return 'Draw';
  const w = g.players.find((p) => p.seat === g.winnerSeat);
  if (!w) return '—';
  const humans = g.players.filter((p) => p.controller === 'human');
  return humans.length === 1 ? (w.controller === 'human' ? 'Won' : 'Lost') : `${w.name} won`;
}

function GameLogModal({ game, onClose }: { game: PlayedGameRow | null; onClose: () => void }) {
  const log = useQuery({ queryKey: ['game-log', game?.id], queryFn: () => api.play.gameLog({ gameId: game!.id }), enabled: !!game });
  const name = (id: string | null | undefined) => game?.players.find((p) => p.forgePlayerId === id)?.name ?? 'Player';
  const lines = (log.data ?? []).map((e) => formatEvent(e, name, () => 'a card')).filter((l) => l && l.kind !== 'minor');
  return (
    <Modal open={!!game} onOpenChange={(o) => !o && onClose()} title="Game log" description={game ? `${game.players.map((p) => `${p.name} (${p.deckName} v${p.versionNumber})`).join(' vs ')} · Forge ${game.engineCommit.slice(0, 10)}` : ''} wide>
      {log.isLoading ? (
        <Spinner />
      ) : (
        <ol className="max-h-[60vh] space-y-0.5 overflow-y-auto text-xs">
          {lines.map((l) => (
            <li key={l!.sequence} className={l!.kind === 'turn' ? 'mt-1.5 font-semibold text-ink' : 'text-ink'}>
              {l!.text}
            </li>
          ))}
          {lines.length === 0 && <li className="text-ink-3">No events recorded.</li>}
        </ol>
      )}
    </Modal>
  );
}

function Setup({ onStarted, initial }: { onStarted: () => void; initial: StartInput | null }) {
  const engine = useEngine();
  const decks = useDecks();
  const history = useQuery({ queryKey: ['play-history'], queryFn: () => api.play.history() });
  const [mode, setMode] = useState<GameMode>(initial?.mode ?? 'human_vs_ai');
  const [a, setA] = useState({ deckId: '', versionId: initial?.seats[0].deckVersionId ?? '' });
  const [b, setB] = useState({ deckId: '', versionId: initial?.seats[1].deckVersionId ?? '' });
  const [aiProfile, setAiProfile] = useState(initial?.seats[1].aiProfile ?? 'Default');
  const [starting, setStarting] = useState<'random' | '0' | '1'>('random');
  const [names, setNames] = useState({ a: 'Player 1', b: 'Player 2' });
  const [revealHands, setRevealHands] = useState(false);
  const [seed, setSeed] = useState('');
  const [localError, setError] = useState<string | null>(null);
  const playError = usePlay((s) => s.error);
  const error = localError ?? playError;
  const [logOf, setLogOf] = useState<PlayedGameRow | null>(null);
  const profiles = engine.data?.capabilities?.aiProfiles ?? ['Default'];

  // Default to the owner's decks when available.
  useEffect(() => {
    const list = decks.data ?? [];
    if (!list.length) return;
    const pick = (name: RegExp, fallback: number) => list.find((d) => name.test(d.name)) ?? list[fallback] ?? list[0]!;
    if (!a.deckId) {
      const d = a.versionId ? list.find((x) => x.latestVersion.id === a.versionId) : pick(/blue tempo/i, 0);
      if (d) setA({ deckId: d.id, versionId: a.versionId || d.latestVersion.id });
    }
    if (!b.deckId) {
      const d = b.versionId ? list.find((x) => x.latestVersion.id === b.versionId) : pick(/dark dreams/i, 1);
      if (d) setB({ deckId: d.id, versionId: b.versionId || d.latestVersion.id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decks.data]);

  const start = useMutation({
    mutationFn: () => {
      const seatA = mode === 'ai_vs_ai' ? { deckVersionId: a.versionId, controller: 'ai' as const, aiProfile } : { deckVersionId: a.versionId, controller: 'human' as const, ...(mode === 'hotseat' ? { name: names.a } : {}) };
      const seatB = mode === 'human_vs_ai' || mode === 'ai_vs_ai' ? { deckVersionId: b.versionId, controller: 'ai' as const, aiProfile } : { deckVersionId: b.versionId, controller: 'human' as const, name: names.b };
      return api.play.start({
        mode,
        seats: [seatA, seatB],
        startingSeat: starting === 'random' ? null : (Number(starting) as 0 | 1),
        ...(seed.trim() ? { seed: Number(seed) } : {}),
        ...(mode === 'ai_vs_ai' ? { revealHands } : {}),
      });
    },
    onSuccess: onStarted,
    onError: (e) => setError(errorMessage(e)),
  });
  const ready = !!a.versionId && !!b.versionId && engine.data?.state !== 'error' && /^\d{0,9}$/.test(seed.trim());

  return (
    <>
      <PageHeader title="Play" subtitle="Play your decks with Forge as the rules engine. Every rule, every option and the AI come from Forge." />
      {error && (
        <Banner
          tone="critical"
          onClose={() => {
            setError(null);
            usePlay.getState().setError(null);
          }}
        >
          {error}
        </Banner>
      )}
      {(decks.data?.length ?? 0) === 0 && !decks.isLoading ? (
        <EmptyState title="No decks yet" action={<Button onClick={() => navigate({ name: 'decks' })}>Go to Decks</Button>}>
          Import or build a deck first.
        </EmptyState>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
          <Card title="New game">
            <div className="space-y-4">
              <div role="radiogroup" aria-label="Mode" className="grid gap-2 sm:grid-cols-3">
                {MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    role="radio"
                    aria-checked={mode === m.mode}
                    onClick={() => setMode(m.mode)}
                    className={cx('rounded-md border p-3 text-left', mode === m.mode ? 'border-accent bg-accent/10' : 'border-line hover:bg-surface-2')}
                  >
                    <div className="text-sm font-medium text-ink">{m.label}</div>
                    <div className="mt-0.5 text-xs text-ink-2">{m.detail}</div>
                  </button>
                ))}
              </div>
              <SeatPicker label={mode === 'human_vs_ai' ? 'Your deck' : mode === 'hotseat' ? 'Player 1 deck' : 'Deck A'} value={a} onChange={setA} testId="play-deck-a" />
              <SeatPicker label={mode === 'human_vs_ai' ? 'Opponent deck' : mode === 'hotseat' ? 'Player 2 deck' : 'Deck B'} value={b} onChange={setB} testId="play-deck-b" />
              <div className="grid gap-3 sm:grid-cols-2">
                {mode !== 'hotseat' ? (
                  <Field label="Forge AI profile" hint="Profiles that exist in this Forge build.">
                    <select aria-label="AI profile" className={inputClass} value={aiProfile ?? 'Default'} onChange={(e) => setAiProfile(e.target.value)}>
                      {profiles.map((p) => (
                        <option key={p}>{p}</option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Player 1">
                      <input className={inputClass} value={names.a} onChange={(e) => setNames({ ...names, a: e.target.value })} />
                    </Field>
                    <Field label="Player 2">
                      <input className={inputClass} value={names.b} onChange={(e) => setNames({ ...names, b: e.target.value })} />
                    </Field>
                  </div>
                )}
                <Field label="Who starts">
                  <select aria-label="Who starts" className={inputClass} value={starting} onChange={(e) => setStarting(e.target.value as typeof starting)}>
                    <option value="random">Coin flip (Forge decides)</option>
                    <option value="0">{mode === 'human_vs_ai' ? 'You' : 'First deck'}</option>
                    <option value="1">{mode === 'human_vs_ai' ? 'Forge AI' : 'Second deck'}</option>
                  </select>
                </Field>
                <Field
                  label="Shuffle seed"
                  hint={/^\d{0,9}$/.test(seed.trim()) ? 'Optional. The same seed gives the same shuffles; the AI may still play differently.' : 'Use a whole number up to 9 digits.'}
                >
                  <input aria-label="Shuffle seed" className={inputClass} value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="random" inputMode="numeric" />
                </Field>
              </div>
              {mode === 'ai_vs_ai' && (
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" checked={revealHands} onChange={(e) => setRevealHands(e.target.checked)} /> Show both hands
                </label>
              )}
              <div className="flex items-center justify-end gap-3">
                {start.isPending && <Spinner label="Starting Forge…" />}
                <Button variant="primary" data-testid="start-game" disabled={!ready || start.isPending} onClick={() => start.mutate()}>
                  Start game
                </Button>
              </div>
            </div>
          </Card>
          <Card title="Recent games">
            {(history.data ?? []).length === 0 ? (
              <div className="text-sm text-ink-2">No games played yet.</div>
            ) : (
              <ul className="divide-y divide-line text-sm" data-testid="play-history">
                {history.data!.slice(0, 15).map((g) => (
                  <li key={g.id} className="py-1.5">
                    <button
                      type="button"
                      className="w-full text-left"
                      title={g.snapshotCount > 0 ? 'Replay this game' : 'Read the game log'}
                      onClick={() => (g.snapshotCount > 0 ? navigate({ name: 'replay', kind: 'played', id: g.id }) : setLogOf(g))}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-ink">{g.players.map((p) => p.deckName).join(' vs ')}</span>
                        <Badge tone={resultText(g) === 'Won' ? 'good' : resultText(g) === 'Engine error' ? 'critical' : 'neutral'}>{resultText(g)}</Badge>
                      </div>
                      <div className="text-xs text-ink-3">
                        {when(g.startedAt)}
                        {g.totalTurns ? ` · ${g.totalTurns} turns` : ''}
                        {g.durationMs ? ` · ${duration(g.durationMs / 1000)}` : ''}
                        {g.mode === 'hotseat' ? ' · hot-seat' : g.mode === 'ai_vs_ai' ? ' · watched' : ''}
                        {g.status === 'completed' && g.outcome === 'win' && g.players.some((p) => p.lossReason)
                          ? ` · ${g.players.find((p) => p.lossReason)!.name}: ${lossReasonText(g.players.find((p) => p.lossReason)!.lossReason)}`
                          : ''}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
      <GameLogModal game={logOf} onClose={() => setLogOf(null)} />
    </>
  );
}

export function PlayPage() {
  const snapshot = usePlay((s) => s.snapshot);
  const loaded = usePlay((s) => s.loaded);
  const load = usePlay((s) => s.load);
  const [lastStart, setLastStart] = useState<StartInput | null>(null);
  const [setupKey, setSetupKey] = useState(0);
  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  if (!loaded) return <Spinner label="Loading…" />;
  if (snapshot) {
    const rematchInput: StartInput = {
      mode: snapshot.mode,
      seats: snapshot.seats.map((s) => ({ deckVersionId: s.deckVersionId, controller: s.controller, aiProfile: s.aiProfile, ...(snapshot.mode === 'hotseat' ? { name: s.name } : {}) })) as StartInput['seats'],
    };
    return (
      <div className="h-full">
        <Battlefield
          key={snapshot.gameId}
          snapshot={snapshot}
          onNewGame={() => {
            setLastStart(rematchInput);
            setSetupKey((k) => k + 1);
            void api.play.close();
          }}
          onRematch={() => {
            void api.play
              .close()
              .then(() => api.play.start(rematchInput))
              .catch((e: unknown) => usePlay.getState().setError(errorMessage(e)));
          }}
        />
      </div>
    );
  }
  return <Setup key={setupKey} initial={lastStart} onStarted={() => undefined} />;
}
