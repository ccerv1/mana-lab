import { analyzeDeck, diffDecks, type DeckAnalysis } from '@mana-lab/analytics';
import { ROLE_LABELS, type CardRole } from '@mana-lab/card-data';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { DeckVersionDetail } from '../../../shared/api';
import { baseLayout, Chart, cssVar } from '../components/Chart';
import { Card, inputClass, inputCls, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { deckInfo, linesFromVersion } from '../lib/deck';
import { num, pct } from '../lib/format';
import { keys, useDecks, useLookup, useVersion } from '../lib/queries';
import { useRouter, type Route } from '../lib/router';

function VersionPicker({ label, swatch, versionId, onChange }: { label: string; swatch: string; versionId?: string; onChange: (versionId: string) => void }) {
  const decks = useDecks();
  const current = useVersion(versionId);
  const deckId = current.data?.deck.id;
  const deck = useQuery({ queryKey: keys.deck(deckId ?? ''), queryFn: () => api.decks.get({ deckId: deckId! }), enabled: !!deckId });
  return (
    <div className="rounded-lg border border-line bg-surface p-3">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-ink-2">
        <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch }} />
        {label}
      </div>
      <div className="flex gap-2">
        <select
          aria-label={`${label} deck`}
          className={inputClass}
          value={deckId ?? ''}
          onChange={(e) => {
            const d = decks.data?.find((x) => x.id === e.target.value);
            if (d) onChange(d.latestVersion.id);
          }}
        >
          <option value="" disabled>
            Choose a deck
          </option>
          {(decks.data ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <select aria-label={`${label} version`} className={inputCls('w-28')} value={versionId ?? ''} onChange={(e) => onChange(e.target.value)} disabled={!deckId}>
          {(deckId ? (deck.data?.versions ?? []) : []).map((v) => (
            <option key={v.id} value={v.id}>
              v{v.versionNumber}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function useAnalysis(v: DeckVersionDetail | undefined, lookup: ReturnType<typeof useLookup>['data']): DeckAnalysis | null {
  return useMemo(() => (v ? analyzeDeck(deckInfo(linesFromVersion(v.cards), lookup)) : null), [v, lookup]);
}

function CurveComparison({ a, b, nameA, nameB }: { a: DeckAnalysis; b: DeckAnalysis; nameA: string; nameB: string }) {
  const { data, layout } = useMemo(() => {
    const x = a.curve.map((c) => c.label);
    const surface = cssVar('--surface');
    const max = Math.max(4, ...a.curve.map((c) => c.all), ...b.curve.map((c) => c.all));
    return {
      data: [
        { type: 'bar', name: nameA, x, y: a.curve.map((c) => c.all), marker: { color: cssVar('--deck-a'), line: { color: surface, width: 2 } }, hovertemplate: `${nameA}<br>Mana value %{x}: %{y}<extra></extra>` },
        { type: 'bar', name: nameB, x, y: b.curve.map((c) => c.all), marker: { color: cssVar('--deck-b'), line: { color: surface, width: 2 } }, hovertemplate: `${nameB}<br>Mana value %{x}: %{y}<extra></extra>` },
      ],
      layout: baseLayout({
        barmode: 'group',
        bargroupgap: 0.08,
        margin: { l: 32, r: 8, t: 28, b: 44 },
        xaxis: { ...(baseLayout().xaxis as object), title: { text: 'Mana value', font: { size: 11 }, standoff: 6 }, type: 'category' },
        yaxis: { ...(baseLayout().yaxis as object), nticks: 5, range: [0, max * 1.1] },
      }),
    };
  }, [a, b, nameA, nameB]);
  return <Chart data={data} layout={layout} height={220} label={`Mana curves of ${nameA} and ${nameB}`} />;
}

function Delta({ a, b, digits = 0, percent }: { a: number; b: number; digits?: number; percent?: boolean }) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return <span className="text-ink-3">—</span>;
  const d = b - a;
  const eps = percent ? 0.0005 : 10 ** -digits / 2;
  if (Math.abs(d) < eps) return <span className="text-ink-3">=</span>;
  const sign = d > 0 ? '+' : '−';
  return <span className="tnum text-ink">{percent ? `${sign}${Math.abs(d * 100).toFixed(digits)} pts` : `${sign}${num(Math.abs(d), digits)}`}</span>;
}

export function DeckComparePage({ versionA: initialA, versionB: initialB }: { versionA?: string; versionB?: string }) {
  const [versionA, setA] = useState(initialA);
  const [versionB, setB] = useState(initialB);
  const replace = useRouter((s) => s.replace);
  const va = useVersion(versionA);
  const vb = useVersion(versionB);
  const lookup = useLookup([...(va.data?.cards ?? []), ...(vb.data?.cards ?? [])].map((c) => c.name));
  const a = useAnalysis(va.data, lookup.data);
  const b = useAnalysis(vb.data, lookup.data);
  const diff = useMemo(() => (va.data && vb.data ? diffDecks(linesFromVersion(va.data.cards), linesFromVersion(vb.data.cards)) : []), [va.data, vb.data]);
  const nameOf = (v: DeckVersionDetail | undefined) => (v ? `${v.deck.name} v${v.version.versionNumber}` : '');
  const nameA = nameOf(va.data);
  const nameB = nameOf(vb.data);
  const pick = (which: 'a' | 'b') => (id: string) => {
    if (which === 'a') setA(id);
    else setB(id);
    const next: Extract<Route, { name: 'deck-compare' }> = { name: 'deck-compare' };
    const a = which === 'a' ? id : versionA;
    const b = which === 'b' ? id : versionB;
    if (a) next.versionA = a;
    if (b) next.versionB = b;
    replace(next);
  };

  const rows: Array<[string, (x: DeckAnalysis) => number, number, boolean?]> = [
    ['Main deck', (x) => x.mainCount, 0],
    ['Sideboard', (x) => x.sideboardCount, 0],
    ['Lands', (x) => x.landCount, 0],
    ['Lands with a mana ability', (x) => x.sources.manaLands, 0],
    ['Creatures', (x) => x.creatureCount, 0],
    ['Average mana value (nonland)', (x) => x.averageManaValue, 2],
    ['Early plays (mana value ≤ 2)', (x) => x.earlyPlays, 0],
    ['Mana rocks', (x) => x.sources.rocks.reduce((n, r) => n + r.quantity, 0), 0],
    ['Rituals', (x) => x.sources.rituals.reduce((n, r) => n + r.quantity, 0), 0],
    ['P(2+ mana lands in opening seven)', (x) => x.openingHand.twoManaLands, 0, true],
  ];
  const roles = a && b ? [...new Set([...Object.keys(a.roles), ...Object.keys(b.roles)])].sort((x, y) => (b.roles[y] ?? 0) + (a.roles[y] ?? 0) - (b.roles[x] ?? 0) - (a.roles[x] ?? 0)) : [];

  return (
    <>
      <PageHeader title="Compare decks" subtitle="Card changes and descriptive statistics. Whether a change helps is a question for the Laboratory." />
      <div className="mb-5 grid gap-3 md:grid-cols-2">
        <VersionPicker label="Deck A" swatch="var(--deck-a)" versionId={versionA} onChange={pick('a')} />
        <VersionPicker label="Deck B" swatch="var(--deck-b)" versionId={versionB} onChange={pick('b')} />
      </div>
      {(va.isLoading || vb.isLoading) && <Spinner label="Loading…" />}
      {a && b && va.data && vb.data && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title={`Changes from A to B (${diff.length})`}>
            {diff.length === 0 ? (
              <div className="text-sm text-ink-2">Same cards (printings may differ).</div>
            ) : (
              <table className="w-full text-sm" aria-label="Card differences">
                <thead className="text-xs text-ink-3">
                  <tr className="border-b border-line">
                    <th className="py-1 text-left font-normal">Card</th>
                    <th className="py-1 text-right font-normal">A</th>
                    <th className="py-1 text-right font-normal">B</th>
                    <th className="py-1 text-right font-normal">Change</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {diff.map((d) => (
                    <tr key={`${d.zone}-${d.name}`}>
                      <td className="py-1 text-ink">
                        {d.name}
                        {d.zone === 'sideboard' && <span className="ml-1 text-xs text-ink-3">(sideboard)</span>}
                      </td>
                      <td className="tnum py-1 text-right text-ink-2">{d.before}</td>
                      <td className="tnum py-1 text-right text-ink-2">{d.after}</td>
                      <td className="tnum py-1 text-right font-medium text-ink">
                        {d.delta > 0 ? `+${d.delta}` : `−${-d.delta}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card title="Statistics">
            <table className="w-full text-sm" aria-label="Deck statistics">
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th className="py-1 text-left font-normal" />
                  <th className="py-1 text-right font-normal">A</th>
                  <th className="py-1 text-right font-normal">B</th>
                  <th className="py-1 text-right font-normal">B − A</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map(([label, f, digits, percent]) => (
                  <tr key={label}>
                    <td className="py-1 text-ink-2">{label}</td>
                    <td className="tnum py-1 text-right text-ink">{percent ? pct(f(a), 0) : num(f(a), digits)}</td>
                    <td className="tnum py-1 text-right text-ink">{percent ? pct(f(b), 0) : num(f(b), digits)}</td>
                    <td className="py-1 text-right">
                      <Delta a={f(a)} b={f(b)} digits={digits} percent={percent} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card title="Mana curves">
            <CurveComparison a={a} b={b} nameA={nameA} nameB={nameB} />
          </Card>
          <Card title="Roles">
            {roles.length === 0 ? (
              <div className="text-sm text-ink-2">No tagged roles.</div>
            ) : (
              <table className="w-full text-sm" aria-label="Role counts">
                <thead className="text-xs text-ink-3">
                  <tr className="border-b border-line">
                    <th className="py-1 text-left font-normal">Role</th>
                    <th className="py-1 text-right font-normal">A</th>
                    <th className="py-1 text-right font-normal">B</th>
                    <th className="py-1 text-right font-normal">B − A</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {roles.map((r) => (
                    <tr key={r}>
                      <td className="py-1 text-ink-2">{ROLE_LABELS[r as CardRole] ?? r}</td>
                      <td className="tnum py-1 text-right text-ink">{a.roles[r] ?? 0}</td>
                      <td className="tnum py-1 text-right text-ink">{b.roles[r] ?? 0}</td>
                      <td className="py-1 text-right">
                        <Delta a={a.roles[r] ?? 0} b={b.roles[r] ?? 0} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
