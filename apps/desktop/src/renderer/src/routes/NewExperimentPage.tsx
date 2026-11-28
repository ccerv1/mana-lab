import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { DeckSwatch } from '../components/status';
import { Banner, Button, Card, Field, inputClass, inputCls, PageHeader, Stat } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, num } from '../lib/format';
import { useAppInfo, useDecks, useEngine, useSettings } from '../lib/queries';
import { navigate } from '../lib/router';
import { ValidationBadge } from './DecksPage';

const PRESETS = [100, 500, 1000, 5000];

function DeckPicker({
  seat,
  deckId,
  versionId,
  onChange,
}: {
  seat: 0 | 1;
  deckId: string;
  versionId: string;
  onChange: (deckId: string, versionId: string) => void;
}) {
  const decks = useDecks();
  const versions = useQuery({ queryKey: ['deck', deckId], queryFn: () => api.decks.get({ deckId }), enabled: !!deckId });
  const selected = versions.data?.versions.find((v) => v.id === versionId);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-ink">
        <DeckSwatch seat={seat} /> Deck {seat === 0 ? 'A' : 'B'}
      </div>
      <Field label="Deck">
        <select
          aria-label={`Deck ${seat === 0 ? 'A' : 'B'}`}
          className={inputClass}
          value={deckId}
          onChange={(e) => {
            const d = decks.data?.find((x) => x.id === e.target.value);
            onChange(e.target.value, d?.latestVersion.id ?? '');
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
        <select aria-label={`Deck ${seat === 0 ? 'A' : 'B'} version`} className={inputClass} value={versionId} disabled={!deckId} onChange={(e) => onChange(deckId, e.target.value)}>
          {(versions.data?.versions ?? []).map((v) => (
            <option key={v.id} value={v.id}>
              v{v.versionNumber}
              {v.notes ? ` — ${v.notes}` : ''}
            </option>
          ))}
        </select>
      </Field>
      {selected && (
        <div className="flex items-center gap-2 text-xs text-ink-2">
          <ValidationBadge valid={selected.validation?.valid ?? null} /> {selected.mainCount} cards
        </div>
      )}
    </div>
  );
}

export function NewExperimentPage({ deckAId, deckVersionAId }: { deckAId?: string; deckVersionAId?: string }) {
  const decks = useDecks();
  const settings = useSettings();
  const engine = useEngine();
  const info = useAppInfo();
  const [a, setA] = useState({ deckId: deckAId ?? '', versionId: deckVersionAId ?? '' });
  const [b, setB] = useState({ deckId: '', versionId: '' });
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [mode, setMode] = useState<'head_to_head' | 'round_robin' | 'variant_comparison'>('head_to_head');
  const [pool, setPool] = useState<string[]>([]); // latest-version ids (round robin / variants)
  const [opponents, setOpponents] = useState<string[]>([]);
  const [games, setGames] = useState(100);
  const [logging, setLogging] = useState<'summary' | 'sampled' | 'full'>('sampled');
  const [startingPlayer, setStartingPlayer] = useState<'alternating' | 'random'>('alternating');
  const [workers, setWorkers] = useState(2);
  const [seed, setSeed] = useState('');
  const [maxTurns, setMaxTurns] = useState<string>('80');
  const [timeoutS, setTimeoutS] = useState(120);
  const [profiles, setProfiles] = useState<[string, string]>(['', '']);
  const [error, setError] = useState<string | null>(null);

  // Default to the first two decks (or the deck we came from plus another one).
  useEffect(() => {
    if (!decks.data) return;
    const first = decks.data.find((d) => d.id !== deckAId) ?? decks.data[0];
    if (!a.deckId && decks.data[0]) setA({ deckId: decks.data[0].id, versionId: decks.data[0].latestVersion.id });
    if (!b.deckId) {
      const other = deckAId ? first : decks.data[1];
      if (other) setB({ deckId: other.id, versionId: other.latestVersion.id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decks.data]);

  useEffect(() => {
    if (!settings.data) return;
    setGames(settings.data.defaultGames);
    setWorkers(settings.data.workers);
    setMaxTurns(settings.data.maxTurns === null ? '' : String(settings.data.maxTurns));
    setTimeoutS(Math.round(settings.data.gameTimeoutMs / 1000));
  }, [settings.data]);

  const deckName = (id: string) => decks.data?.find((d) => d.id === id)?.name ?? '';
  const autoName = useMemo(() => {
    if (mode === 'round_robin') return pool.length >= 3 ? `Round robin of ${pool.length} decks` : '';
    if (mode === 'variant_comparison') return pool.length && opponents.length ? `${pool.length} variant(s) vs ${opponents.length} opponent(s)` : '';
    return a.deckId && b.deckId ? `${deckName(a.deckId)} vs ${deckName(b.deckId)}` : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.deckId, b.deckId, decks.data, mode, pool.length, opponents.length]);
  useEffect(() => {
    if (!nameTouched) setName(autoName);
  }, [autoName, nameTouched]);

  const create = useMutation({
    mutationFn: () =>
      api.experiments.create({
        name: name.trim() || autoName,
        mode,
        ...(mode === 'head_to_head' ? { deckVersionAId: a.versionId, deckVersionBId: b.versionId } : { deckVersionIds: pool, opponentVersionIds: opponents }),
        games,
        startingPlayer,
        baseSeed: seed.trim() ? Number(seed) : undefined,
        maxTurns: maxTurns.trim() ? Number(maxTurns) : null,
        gameTimeoutMs: timeoutS * 1000,
        workers,
        aiProfiles: profiles,
        logging,
        start: true,
      }),
    onSuccess: (e) => navigate({ name: 'experiment', experimentId: e.id }),
    onError: (e) => setError(errorMessage(e)),
  });

  const aiProfiles = engine.data?.capabilities?.aiProfiles.filter((p) => !p.startsWith('Random')) ?? [];
  const heap = settings.data?.heapMbPerWorker ?? 1536;
  const seedValid = !seed.trim() || /^\d{1,9}$/.test(seed.trim());
  const turnsValid = !maxTurns.trim() || (Number(maxTurns) >= 4 && Number(maxTurns) <= 500);
  const matchupCount =
    mode === 'head_to_head' ? 1 : mode === 'round_robin' ? (pool.length * (pool.length - 1)) / 2 : pool.length * opponents.filter((o) => !pool.includes(o)).length;
  const decksChosen = mode === 'head_to_head' ? !!(a.versionId && b.versionId) : mode === 'round_robin' ? pool.length >= 3 : matchupCount >= 1;
  const ready = decksChosen && games >= 1 && seedValid && turnsValid && engine.data?.state !== 'error';
  const toggle = (list: string[], set: (l: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const deckChecklist = (label: string, list: string[], set: (l: string[]) => void) => (
    <fieldset>
      <legend className="mb-1 text-xs font-semibold text-ink-2">{label}</legend>
      <ul className="max-h-56 space-y-0.5 overflow-y-auto">
        {(decks.data ?? []).map((d) => (
          <li key={d.id}>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" aria-label={`${label}: ${d.name}`} checked={list.includes(d.latestVersion.id)} onChange={() => toggle(list, set, d.latestVersion.id)} />
              {d.name} <span className="text-xs text-ink-3">v{d.latestVersion.versionNumber}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );

  return (
    <>
      <PageHeader title="New experiment" subtitle="Forge's AI plays every deck; every game is recorded." />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {engine.data?.state === 'error' && <Banner tone="critical">The Forge engine is unavailable: {engine.data.message}</Banner>}

      <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
        <div className="space-y-5">
          <Card title="Decks">
            <div role="radiogroup" aria-label="Experiment type" className="mb-4 flex flex-wrap gap-2">
              {(
                [
                  ['head_to_head', 'Head-to-head', 'Two exact deck versions.'],
                  ['round_robin', 'Round robin', 'Every pair among three or more decks.'],
                  ['variant_comparison', 'Variants vs gauntlet', 'Each of your variants against each opponent.'],
                ] as const
              ).map(([m, label, hint]) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => setMode(m)}
                  title={hint}
                  className={`rounded-md border px-3 py-1.5 text-sm ${mode === m ? 'border-accent bg-accent/10 text-ink' : 'border-line text-ink-2 hover:bg-surface-2'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {mode === 'head_to_head' ? (
              <div className="grid gap-6 md:grid-cols-2">
                <DeckPicker seat={0} deckId={a.deckId} versionId={a.versionId} onChange={(deckId, versionId) => setA({ deckId, versionId })} />
                <DeckPicker seat={1} deckId={b.deckId} versionId={b.versionId} onChange={(deckId, versionId) => setB({ deckId, versionId })} />
              </div>
            ) : mode === 'round_robin' ? (
              deckChecklist('Decks (latest versions)', pool, setPool)
            ) : (
              <div className="grid gap-6 md:grid-cols-2">
                {deckChecklist('Your variants', pool, setPool)}
                {deckChecklist('Opponents', opponents, setOpponents)}
              </div>
            )}
            {mode !== 'head_to_head' && <div className="mt-2 text-xs text-ink-3">{num(matchupCount)} matchup(s) × the games below. Each deck version is used exactly as saved.</div>}
          </Card>

          <Card title="Games">
            <div className="space-y-4">
              <Field label="Experiment name">
                <input
                  className={inputClass}
                  value={name}
                  onChange={(e) => {
                    setNameTouched(true);
                    setName(e.target.value);
                  }}
                />
              </Field>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-2">Games</div>
                <div className="flex flex-wrap items-center gap-2">
                  {PRESETS.map((n) => (
                    <Button key={n} size="sm" variant={games === n ? 'primary' : 'secondary'} onClick={() => setGames(n)}>
                      {num(n)}
                    </Button>
                  ))}
                  <input
                    aria-label="Number of games"
                    type="number"
                    min={1}
                    max={100000}
                    className={inputCls('w-28')}
                    value={games}
                    onChange={(e) => setGames(Math.max(1, Math.min(100_000, Number(e.target.value) || 1)))}
                  />
                </div>
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-2">Starting player</div>
                <div className="flex gap-2">
                  <Button size="sm" variant={startingPlayer === 'alternating' ? 'primary' : 'secondary'} onClick={() => setStartingPlayer('alternating')}>
                    Alternating
                  </Button>
                  <Button size="sm" variant={startingPlayer === 'random' ? 'primary' : 'secondary'} onClick={() => setStartingPlayer('random')}>
                    Random
                  </Button>
                </div>
                <div className="mt-1 text-xs text-ink-3">Alternating puts each deck on the play in exactly half the games.</div>
              </div>
            </div>
          </Card>

          <Card title="Engine settings">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Parallel workers" hint={`Each worker is a Forge JVM with ${num(heap)} MB heap. This machine has ${info.data?.cpuCount ?? '?'} CPU threads.`}>
                <input type="number" min={1} max={32} className={inputClass} value={workers} onChange={(e) => setWorkers(Math.max(1, Math.min(32, Number(e.target.value) || 1)))} />
              </Field>
              <Field label="Random seed" hint={seedValid ? 'Blank picks one; it is always recorded.' : 'Use a whole number up to 9 digits.'}>
                <input className={inputClass} value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="random" inputMode="numeric" />
              </Field>
              <Field label="Turn limit" hint={turnsValid ? 'Games reaching it are reported separately, not as draws. Blank = none.' : 'Between 4 and 500.'}>
                <input className={inputClass} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder="none" inputMode="numeric" />
              </Field>
              <Field label="Replays" hint="A full log (every event and the board at each step) takes about 0.1 MB per game.">
                <select aria-label="Replays" className={inputClass} value={logging} onChange={(e) => setLogging(e.target.value as typeof logging)}>
                  <option value="sampled">Keep every tenth game for replay</option>
                  <option value="full">Keep every game for replay</option>
                  <option value="summary">Results only (no replays)</option>
                </select>
              </Field>
              <Field label="Time limit per game (seconds)" hint="Exceeding it records a timeout, never a loss.">
                <input type="number" min={5} max={3600} className={inputClass} value={timeoutS} onChange={(e) => setTimeoutS(Math.max(5, Math.min(3600, Number(e.target.value) || 120)))} />
              </Field>
              {([0, 1] as const).map((seat) => (
                <Field key={seat} label={`AI profile for deck ${seat === 0 ? 'A' : 'B'}`} hint="Profiles that exist in this Forge build.">
                  <select
                    className={inputClass}
                    value={profiles[seat]}
                    onChange={(e) => setProfiles(seat === 0 ? [e.target.value, profiles[1]] : [profiles[0], e.target.value])}
                  >
                    <option value="">Default</option>
                    {aiProfiles
                      .filter((p) => p !== 'Default')
                      .map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                  </select>
                </Field>
              ))}
            </div>
          </Card>
        </div>

        <aside className="space-y-3">
          <Stat
            label="Total games"
            value={num(games * matchupCount)}
            detail={mode === 'head_to_head' ? `${deckName(a.deckId) || 'Deck A'} vs ${deckName(b.deckId) || 'Deck B'}` : `${num(matchupCount)} matchups × ${num(games)} games`}
          />
          <Stat label="Engine processes" value={num(Math.min(workers, Math.ceil(games / (settings.data?.batchSize ?? 50))))} detail={`about ${num((Math.min(workers, Math.ceil(games / (settings.data?.batchSize ?? 50))) * (heap + 300)) / 1024, 1)} GB of memory`} />
          <Button variant="primary" className="w-full" disabled={!ready || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? 'Starting…' : 'Start experiment'}
          </Button>
          <p className="text-xs text-ink-3">You can cancel at any time. Recorded games are kept and the rest can be resumed later.</p>
        </aside>
      </div>
    </>
  );
}
