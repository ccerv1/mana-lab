import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { BUDGET_PRESETS, budgetProblems, plannedGames, type BudgetPreset, type OptimizerBudget } from '@mana-lab/optimizer';
import { Banner, Button, Card, Field, inputClass, PageHeader, Stat } from '../components/ui';
import { api } from '../lib/api';
import { duration, errorMessage, num } from '../lib/format';
import { keys, useAppInfo, useDecks, useEngine, useExperiments, useSettings } from '../lib/queries';
import { measuredGamesPerMinute } from '../lib/throughput';
import { navigate } from '../lib/router';
import { formatSubstitution } from '../../../shared/optimizer';

const COLORS = [
  ['W', 'White'],
  ['U', 'Blue'],
  ['B', 'Black'],
  ['R', 'Red'],
  ['G', 'Green'],
] as const;

const PRESET_LABEL: Record<BudgetPreset | 'custom', string> = { quick: 'Quick', standard: 'Standard', thorough: 'Thorough', custom: 'Custom' };
const SKIP_LABEL: Record<string, string> = {
  locked: 'locked cards',
  excluded: 'excluded cards',
  colors: 'outside the allowed colors',
  mana: 'no mana source for its color',
  collection: 'not enough copies in the collection',
  sets: 'not in the preferred sets',
  lands: 'land count out of range',
  role: 'no shared role',
};
/** Reference throughput (docs/forge-integration.md): 4 workers, ~60 games per minute. */
const REFERENCE_GAMES_PER_MINUTE = 60;

const splitNames = (text: string) =>
  text
    .split(/[\n,;]/)
    .map((x) => x.trim())
    .filter(Boolean);

export function NewOptimizationPage({ deckId, versionId }: { deckId?: string; versionId?: string }) {
  const decks = useDecks();
  const settings = useSettings();
  const engine = useEngine();
  const info = useAppInfo();
  const experiments = useExperiments();
  const measured = measuredGamesPerMinute(experiments.data ?? []);
  const gamesPerMinute = measured?.gamesPerMinute ?? REFERENCE_GAMES_PER_MINUTE;
  const [deck, setDeck] = useState({ deckId: deckId ?? '', versionId: versionId ?? '' });
  const [opponents, setOpponents] = useState<Record<string, number>>({});
  const [holdouts, setHoldouts] = useState<string[]>([]);
  const [objective, setObjective] = useState<'weighted' | 'worst_case'>('weighted');
  const [minimum, setMinimum] = useState('');
  const [collection, setCollection] = useState<'unassigned' | 'owned' | 'any'>('unassigned');
  const [basicsUnlimited, setBasicsUnlimited] = useState(true);
  const [locked, setLocked] = useState<string[]>([]);
  const [excludedText, setExcludedText] = useState('');
  const [lands, setLands] = useState({ min: 0, max: 0 });
  const [colors, setColors] = useState('');
  const [roleMatching, setRoleMatching] = useState<'same_role' | 'same_type' | 'any'>('same_role');
  const [setsText, setSetsText] = useState('');
  const [rounds, setRounds] = useState(2);
  const [maxCopies, setMaxCopies] = useState(1);
  const [useSideboard, setUseSideboard] = useState(true);
  const [preset, setPreset] = useState<BudgetPreset | 'custom'>('quick');
  const [budget, setBudget] = useState<OptimizerBudget>(BUDGET_PRESETS.quick);
  const [seed, setSeed] = useState('');
  const [workers, setWorkers] = useState(2);
  const [maxTurns, setMaxTurns] = useState('80');
  const [timeoutS, setTimeoutS] = useState(120);
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!decks.data || deck.deckId) return;
    const first = decks.data[0];
    if (first) setDeck({ deckId: first.id, versionId: first.latestVersion.id });
  }, [decks.data, deck.deckId]);
  useEffect(() => {
    if (!settings.data) return;
    setWorkers(settings.data.workers);
    setMaxTurns(settings.data.maxTurns === null ? '' : String(settings.data.maxTurns));
    setTimeoutS(Math.round(settings.data.gameTimeoutMs / 1000));
  }, [settings.data]);

  const versions = useQuery({ queryKey: ['deck', deck.deckId], queryFn: () => api.decks.get({ deckId: deck.deckId }), enabled: !!deck.deckId });
  const detail = useQuery({ queryKey: keys.version(deck.versionId), queryFn: () => api.decks.version({ versionId: deck.versionId }), enabled: !!deck.versionId });
  const mainCards = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of detail.data?.cards ?? []) if (c.zone === 'main') m.set(c.name, (m.get(c.name) ?? 0) + c.quantity);
    return [...m.entries()].map(([n, quantity]) => ({ name: n, quantity })).sort((a, b) => a.name.localeCompare(b.name));
  }, [detail.data]);
  const names = mainCards.map((c) => c.name);
  const lookup = useQuery({ queryKey: keys.lookup(names), queryFn: () => api.cards.lookup({ names }), enabled: names.length > 0 });

  // Defaults from the deck: its colors and land count (±2).
  useEffect(() => {
    if (!lookup.data || mainCards.length === 0) return;
    const landCount = mainCards.reduce((n, c) => n + (lookup.data[c.name]?.isLand ? c.quantity : 0), 0);
    const identity = new Set(mainCards.flatMap((c) => [...(lookup.data[c.name]?.colorIdentity ?? '')]));
    setLands({ min: Math.max(0, landCount - 2), max: landCount + 2 });
    setColors(COLORS.map(([c]) => c).filter((c) => identity.has(c)).join(''));
    setLocked([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookup.data, deck.versionId]);

  const deckName = decks.data?.find((d) => d.id === deck.deckId)?.name ?? '';
  const opponentIds = Object.keys(opponents);
  const autoName = deckName && opponentIds.length ? `${deckName} vs ${opponentIds.length} opponent${opponentIds.length === 1 ? '' : 's'}` : '';
  useEffect(() => {
    if (!nameTouched) setName(autoName);
  }, [autoName, nameTouched]);

  const constraints = {
    locked,
    excluded: splitNames(excludedText),
    minLands: lands.min,
    maxLands: lands.max,
    allowedColors: colors,
    preferredSets: splitNames(setsText).length ? splitNames(setsText).map((s) => s.toUpperCase()) : null,
    roleMatching,
    maxCopies,
    useSideboard,
  };
  const previewInput = { baselineVersionId: deck.versionId, constraints, collection, basicLandsUnlimited: basicsUnlimited };
  const preview = useQuery({
    queryKey: ['optimizer-preview', JSON.stringify(previewInput)],
    queryFn: () => api.optimizer.preview(previewInput),
    enabled: !!deck.versionId && lands.max > 0 && lands.min <= lands.max,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const seedValid = !seed.trim() || /^\d{1,9}$/.test(seed.trim());
  const minValid = !minimum.trim() || (Number(minimum) >= 0 && Number(minimum) <= 100);
  const problems = budgetProblems(budget);
  const planned = plannedGames(budget, opponentIds.length, holdouts.length, rounds);
  const ready = !!deck.versionId && opponentIds.length > 0 && seedValid && minValid && problems.length === 0 && lands.min <= lands.max && engine.data?.state !== 'error';

  const create = useMutation({
    mutationFn: () =>
      api.optimizer.create({
        start: true,
        config: {
          name: name.trim() || autoName,
          baselineVersionId: deck.versionId,
          opponents: opponentIds.map((v) => ({ versionId: v, weight: opponents[v] ?? 1 })),
          holdoutVersionIds: holdouts.filter((h) => !(h in opponents)),
          objective,
          minimumWinRate: minimum.trim() ? Number(minimum) / 100 : null,
          constraints,
          collection,
          basicLandsUnlimited: basicsUnlimited,
          maxSubstitutions: rounds,
          budget,
          baseSeed: seed.trim(),
          maxTurns: maxTurns.trim() ? Number(maxTurns) : null,
          timeoutMs: timeoutS * 1000,
          workers,
          aiProfileIds: ['', ''],
        },
      }),
    onSuccess: (r) => navigate({ name: 'optimization', optimizationId: r.id }),
    onError: (e) => setError(errorMessage(e)),
  });

  const others = (decks.data ?? []).filter((d) => d.id !== deck.deckId);
  const setStage = (i: number, patch: Partial<OptimizerBudget['stages'][number]>) =>
    setBudget({ ...budget, stages: budget.stages.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const numberInput = (label: string, value: number, onChange: (n: number) => void, max = 100_000) => (
    <input
      aria-label={label}
      type="number"
      min={1}
      max={max}
      className={`${inputClass} w-24`}
      value={value}
      onChange={(e) => onChange(Math.max(1, Math.min(max, Number(e.target.value) || 1)))}
    />
  );

  return (
    <>
      <PageHeader title="New optimization" subtitle="Card substitutions, screened with more games for the promising ones, then checked again on fresh games." />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="space-y-5">
          <Card title="Deck and opponents">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Deck to improve">
                <select
                  aria-label="Deck to improve"
                  className={inputClass}
                  value={deck.deckId}
                  onChange={(e) => {
                    const d = decks.data?.find((x) => x.id === e.target.value);
                    setDeck({ deckId: e.target.value, versionId: d?.latestVersion.id ?? '' });
                    setOpponents({});
                    setHoldouts([]);
                  }}
                >
                  {(decks.data ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Version">
                <select aria-label="Version" className={inputClass} value={deck.versionId} onChange={(e) => setDeck({ ...deck, versionId: e.target.value })}>
                  {(versions.data?.versions ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber}
                      {v.notes ? ` — ${v.notes}` : ''}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="mt-4 grid gap-6 md:grid-cols-2">
              <fieldset>
                <legend className="mb-1 text-xs font-semibold text-ink-2">Opponents to optimize against (importance)</legend>
                <ul className="space-y-1">
                  {others.map((d) => {
                    const v = d.latestVersion.id;
                    const on = v in opponents;
                    return (
                      <li key={d.id} className="flex items-center gap-2 text-sm text-ink">
                        <label className="flex flex-1 items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label={`Opponent: ${d.name}`}
                            checked={on}
                            onChange={() => {
                              const next = { ...opponents };
                              if (on) delete next[v];
                              else next[v] = 1;
                              setOpponents(next);
                              setHoldouts(holdouts.filter((h) => h !== v));
                            }}
                          />
                          {d.name} <span className="text-xs text-ink-3">v{d.latestVersion.versionNumber}</span>
                        </label>
                        {on && (
                          <select aria-label={`Importance of ${d.name}`} className={`${inputClass} h-7 w-24 text-xs`} value={opponents[v]} onChange={(e) => setOpponents({ ...opponents, [v]: Number(e.target.value) })}>
                            <option value={1}>normal</option>
                            <option value={2}>×2</option>
                            <option value={3}>×3</option>
                          </select>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
              <fieldset>
                <legend className="mb-1 text-xs font-semibold text-ink-2">Held-out opponents (validation only)</legend>
                <ul className="space-y-1">
                  {others
                    .filter((d) => !(d.latestVersion.id in opponents))
                    .map((d) => (
                      <li key={d.id}>
                        <label className="flex items-center gap-2 text-sm text-ink">
                          <input
                            type="checkbox"
                            aria-label={`Held-out opponent: ${d.name}`}
                            checked={holdouts.includes(d.latestVersion.id)}
                            onChange={() =>
                              setHoldouts(holdouts.includes(d.latestVersion.id) ? holdouts.filter((h) => h !== d.latestVersion.id) : [...holdouts, d.latestVersion.id])
                            }
                          />
                          {d.name}
                        </label>
                      </li>
                    ))}
                </ul>
                <p className="mt-1 text-xs text-ink-3">The search never sees these; the final check reports them separately, which shows whether a change only helps against the opponents it was tuned for.</p>
              </fieldset>
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Field label="Objective">
                <select aria-label="Objective" className={inputClass} value={objective} onChange={(e) => setObjective(e.target.value as typeof objective)}>
                  <option value="weighted">Average win rate (by importance)</option>
                  <option value="worst_case">Worst matchup</option>
                </select>
              </Field>
              <Field label="Minimum win rate against every opponent (%)" hint={minValid ? 'Optional. Candidates below it rank last.' : 'Between 0 and 100.'}>
                <input aria-label="Minimum win rate" className={inputClass} value={minimum} onChange={(e) => setMinimum(e.target.value)} placeholder="none" inputMode="decimal" />
              </Field>
            </div>
          </Card>

          <Card title="Which changes are allowed">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="New cards may come from">
                <select aria-label="New cards may come from" className={inputClass} value={collection} onChange={(e) => setCollection(e.target.value as typeof collection)}>
                  <option value="unassigned">My collection, copies my other decks don't use</option>
                  <option value="owned">My collection, any copies I own</option>
                  <option value="any">Any card Forge supports</option>
                </select>
              </Field>
              <Field label="Spell replacements">
                <select aria-label="Spell replacements" className={inputClass} value={roleMatching} onChange={(e) => setRoleMatching(e.target.value as typeof roleMatching)}>
                  <option value="same_role">Share a role with the card they replace</option>
                  <option value="same_type">Same kind (creature or not)</option>
                  <option value="any">Any spell</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={basicsUnlimited} onChange={(e) => setBasicsUnlimited(e.target.checked)} /> Basic lands are unlimited
              </label>
              <label className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" className="mt-1" checked={useSideboard} onChange={(e) => setUseSideboard(e.target.checked)} />
                <span>
                  Swap with the sideboard
                  <span className="block text-xs text-ink-3">Sideboard cards may come in; the cut copies go to the sideboard. No further copies are needed.</span>
                </span>
              </label>
              <div className="flex items-end gap-3">
                <Field label="Lands, minimum">
                  <input aria-label="Minimum lands" type="number" min={0} className={`${inputClass} w-20`} value={lands.min} onChange={(e) => setLands({ ...lands, min: Math.max(0, Number(e.target.value) || 0) })} />
                </Field>
                <Field label="maximum">
                  <input aria-label="Maximum lands" type="number" min={0} className={`${inputClass} w-20`} value={lands.max} onChange={(e) => setLands({ ...lands, max: Math.max(0, Number(e.target.value) || 0) })} />
                </Field>
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-ink-2">Allowed colors for new cards</div>
                <div className="flex gap-1.5">
                  {COLORS.map(([c, label]) => (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={colors.includes(c)}
                      title={label}
                      onClick={() => setColors(COLORS.map(([x]) => x).filter((x) => (x === c ? !colors.includes(c) : colors.includes(x))).join(''))}
                      className={`h-8 w-9 rounded-md border text-sm font-semibold ${colors.includes(c) ? 'border-accent bg-accent/15 text-ink' : 'border-line text-ink-3'}`}
                    >
                      {c}
                    </button>
                  ))}
                </div>
                <div className="mt-1 text-xs text-ink-3">Colorless cards are always allowed. A new color also needs a mana source in the deck.</div>
              </div>
              <Field label="Preferred sets (codes)" hint="Optional, e.g. LEA, LEB, ARN. Basic lands are exempt.">
                <input aria-label="Preferred sets" className={inputClass} value={setsText} onChange={(e) => setSetsText(e.target.value)} placeholder="any set" />
              </Field>
              <Field label="Never add these cards" hint="One per line or comma separated.">
                <textarea aria-label="Never add these cards" className={`${inputClass} h-20 py-1.5`} value={excludedText} onChange={(e) => setExcludedText(e.target.value)} />
              </Field>
              <Field label="Rounds (most changes)" hint="Each round makes one change, starting from the previous round's best deck; it stops early when nothing beats the current deck.">
                {numberInput('Rounds', rounds, setRounds, 10)}
              </Field>
              <Field label="Copies per change" hint="With more than one, a change may also swap several copies of a card for as many of another (e.g. −2 Psychic Venom +2 Power Sink). More variants share the same first-stage budget.">
                <select aria-label="Copies per change" className={inputClass} value={maxCopies} onChange={(e) => setMaxCopies(Number(e.target.value))}>
                  <option value={1}>One copy</option>
                  <option value={2}>Up to 2 copies</option>
                  <option value={3}>Up to 3 copies</option>
                  <option value={4}>Up to 4 copies</option>
                </select>
              </Field>
            </div>
            <fieldset className="mt-4">
              <legend className="mb-1 text-xs font-semibold text-ink-2">Keep every copy of (locked)</legend>
              <div className="grid max-h-56 grid-cols-2 gap-x-4 gap-y-0.5 overflow-y-auto md:grid-cols-3">
                {mainCards.map((c) => (
                  <label key={c.name} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      aria-label={`Lock ${c.name}`}
                      checked={locked.includes(c.name)}
                      onChange={() => setLocked(locked.includes(c.name) ? locked.filter((x) => x !== c.name) : [...locked, c.name])}
                    />
                    <span className="truncate">
                      {c.quantity} {c.name}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </Card>

          <Card title="Simulation budget">
            <div role="radiogroup" aria-label="Budget" className="mb-3 flex flex-wrap gap-2">
              {(['quick', 'standard', 'thorough', 'custom'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={preset === p}
                  onClick={() => {
                    setPreset(p);
                    if (p !== 'custom') setBudget(BUDGET_PRESETS[p]);
                  }}
                  className={`rounded-md border px-3 py-1.5 text-sm ${preset === p ? 'border-accent bg-accent/10 text-ink' : 'border-line text-ink-2 hover:bg-surface-2'}`}
                >
                  {PRESET_LABEL[p]}
                </button>
              ))}
            </div>
            <table className="text-sm">
              <thead className="text-left text-xs text-ink-2">
                <tr>
                  <th className="pb-1 pr-4 font-medium">Step</th>
                  <th className="pb-1 pr-4 font-medium">Decks</th>
                  <th className="pb-1 font-medium">Games each, per opponent</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="py-1 pr-4 text-ink">Baseline</td>
                  <td className="py-1 pr-4 text-ink-2">1</td>
                  <td className="py-1">{preset === 'custom' ? numberInput('Baseline games', budget.baselineGames, (n) => setBudget({ ...budget, baselineGames: n })) : num(budget.baselineGames)}</td>
                </tr>
                {budget.stages.map((s, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-4 text-ink">Stage {i + 1}</td>
                    <td className="py-1 pr-4 text-ink-2">{preset === 'custom' ? numberInput(`Stage ${i + 1} candidates`, s.candidates, (n) => setStage(i, { candidates: n }), 500) : `${num(s.candidates)} + starting deck`}</td>
                    <td className="py-1">{preset === 'custom' ? numberInput(`Stage ${i + 1} games`, s.games, (n) => setStage(i, { games: n })) : num(s.games)}</td>
                  </tr>
                ))}
                <tr>
                  <td className="py-1 pr-4 text-ink">Validation</td>
                  <td className="py-1 pr-4 text-ink-2">2 (baseline and result)</td>
                  <td className="py-1">{preset === 'custom' ? numberInput('Validation games', budget.validationGames, (n) => setBudget({ ...budget, validationGames: n })) : num(budget.validationGames)}</td>
                </tr>
              </tbody>
            </table>
            {preset === 'custom' && (
              <div className="mt-2 flex gap-2">
                <Button size="sm" disabled={budget.stages.length >= 8} onClick={() => setBudget({ ...budget, stages: [...budget.stages, { candidates: 1, games: (budget.stages.at(-1)?.games ?? 50) * 4 }] })}>
                  Add stage
                </Button>
                <Button size="sm" disabled={budget.stages.length <= 1} onClick={() => setBudget({ ...budget, stages: budget.stages.slice(0, -1) })}>
                  Remove last stage
                </Button>
              </div>
            )}
            {problems.length > 0 && <div className="mt-2 text-xs text-critical">✕ {problems.join(' ')}</div>}
            <p className="mt-2 text-xs text-ink-3">
              Each stage keeps the best candidates by win rate so far; the starting deck plays every stage on the same seeds as a reference. Validation uses seeds the search never saw.
            </p>
          </Card>

          <Card title="Engine settings">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Optimization name">
                <input
                  className={inputClass}
                  value={name}
                  onChange={(e) => {
                    setNameTouched(true);
                    setName(e.target.value);
                  }}
                />
              </Field>
              <Field label="Parallel workers" hint={`This machine has ${info.data?.cpuCount ?? '?'} CPU threads.`}>
                <input aria-label="Parallel workers" type="number" min={1} max={32} className={inputClass} value={workers} onChange={(e) => setWorkers(Math.max(1, Math.min(32, Number(e.target.value) || 1)))} />
              </Field>
              <Field label="Random seed" hint={seedValid ? 'Blank picks one; it is always recorded.' : 'Use a whole number up to 9 digits.'}>
                <input aria-label="Random seed" className={inputClass} value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="random" inputMode="numeric" />
              </Field>
              <Field label="Turn limit" hint="Games reaching it are excluded from win rates, never counted as losses.">
                <input aria-label="Turn limit" className={inputClass} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder="none" inputMode="numeric" />
              </Field>
              <Field label="Time limit per game (seconds)" hint="Exceeding it records a timeout, never a loss.">
                <input type="number" min={5} max={3600} className={inputClass} value={timeoutS} onChange={(e) => setTimeoutS(Math.max(5, Math.min(3600, Number(e.target.value) || 120)))} />
              </Field>
            </div>
          </Card>
        </div>

        <aside className="space-y-3">
          <div className="rounded-lg border border-line bg-surface px-4 py-3" data-testid="optimizer-preview">
            <div className="text-xs font-medium text-ink-2">Possible substitutions</div>
            {preview.isError && <div className="mt-1 text-sm text-critical">✕ {errorMessage(preview.error)}</div>}
            {preview.data && (
              <>
                <div className="mt-1 text-2xl font-semibold text-ink">{num(preview.data.possible)}</div>
                <div className="text-xs text-ink-2">
                  from {num(preview.data.poolSize)} cards that may be added; the first {num(budget.stages[0]?.candidates ?? 0)} that Forge accepts are tried
                </div>
                {preview.data.first.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-xs text-ink-2">
                    {preview.data.first.slice(0, 5).map((s) => (
                      <li key={`${s.remove}>${s.add}>${s.copies ?? 1}`}>
                        {formatSubstitution(s)}
                      </li>
                    ))}
                  </ul>
                )}
                {Object.entries(preview.data.skipped).some(([, n]) => n > 0) && (
                  <div className="mt-2 text-xs text-ink-3">
                    Ruled out:{' '}
                    {Object.entries(preview.data.skipped)
                      .filter(([, n]) => n > 0)
                      .map(([k, n]) => `${num(n)} ${SKIP_LABEL[k] ?? k}`)
                      .join(', ')}
                  </div>
                )}
                <div className="mt-2 text-xs text-ink-3">Order without card observations; the run reorders by the baseline games.</div>
              </>
            )}
          </div>
          <Stat
            label="Games, at most"
            value={num(planned.total)}
            detail={`baseline ${num(planned.baseline)} · search ${num(planned.search)} · validation ${num(planned.validation)}`}
          />
          <p className="text-xs text-ink-3">
            {measured
              ? `At ${num(gamesPerMinute, 0)} games per minute (the median of your last ${measured.basis} completed experiment${measured.basis === 1 ? '' : 's'} on this computer)`
              : `At ${REFERENCE_GAMES_PER_MINUTE} games per minute (four workers on the reference machine; run an experiment to measure this computer)`}{' '}
            that is up to about {duration((planned.total / gamesPerMinute) * 60)}. You can cancel and resume at any time; finished games are kept.
          </p>
          <Button variant="primary" className="w-full" disabled={!ready || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? 'Starting…' : 'Start optimization'}
          </Button>
          {opponentIds.length === 0 && <p className="text-xs text-ink-3">Choose at least one opponent.</p>}
        </aside>
      </div>
    </>
  );
}
