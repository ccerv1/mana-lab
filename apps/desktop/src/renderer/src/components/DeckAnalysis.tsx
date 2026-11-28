import { COLORS, type DeckAnalysis as Analysis, type ManaSourceLine } from '@mana-lab/analytics';
import { ROLE_LABELS, type CardRole } from '@mana-lab/card-data';
import { useMemo } from 'react';
import { num, pct } from '../lib/format';
import { baseLayout, Chart, cssVar } from './Chart';
import { cx } from './ui';

const COLOR_NAMES: Record<string, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };

function MiniStat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-md border border-line px-3 py-2">
      <div className="text-[11px] font-medium text-ink-2">{label}</div>
      <div className="tnum text-lg font-semibold text-ink">{value}</div>
      {detail && <div className="text-[11px] text-ink-3">{detail}</div>}
    </div>
  );
}

/** Mana curve: creatures vs other nonland spells, stacked, with totals labelled on each bar. */
export function CurveChart({ analysis, height = 200 }: { analysis: Analysis; height?: number }) {
  const { data, layout } = useMemo(() => {
    const x = analysis.curve.map((b) => b.label);
    const creatures = analysis.curve.map((b) => b.creatures);
    const other = analysis.curve.map((b) => b.all - b.creatures);
    const surface = cssVar('--surface');
    const totals = analysis.curve.map((b) => b.all);
    return {
      data: [
        {
          type: 'bar',
          name: 'Creatures',
          x,
          y: creatures,
          marker: { color: cssVar('--curve-creature'), line: { color: surface, width: 2 } },
          hovertemplate: 'Mana value %{x}<br>Creatures: %{y}<extra></extra>',
        },
        {
          type: 'bar',
          name: 'Other spells',
          x,
          y: other,
          text: totals.map((t) => (t > 0 ? String(t) : '')),
          textposition: 'outside',
          cliponaxis: false,
          textfont: { color: cssVar('--ink-2'), size: 11 },
          marker: { color: cssVar('--curve-other'), line: { color: surface, width: 2 } },
          hovertemplate: 'Mana value %{x}<br>Other spells: %{y}<extra></extra>',
        },
      ],
      layout: baseLayout({
        barmode: 'stack',
        margin: { l: 32, r: 8, t: 28, b: 44 },
        xaxis: { ...(baseLayout().xaxis as object), title: { text: 'Mana value', font: { size: 11 }, standoff: 6 }, type: 'category' },
        yaxis: { ...(baseLayout().yaxis as object), nticks: 5, range: [0, Math.max(4, ...totals) * 1.18] },
        showlegend: true,
      }),
    };
  }, [analysis]);
  return (
    <div>
      <Chart data={data} layout={layout} height={height} label={`Mana curve: ${analysis.curve.map((b) => `${b.label}: ${b.all}`).join(', ')}`} />
      <table className="sr-only" aria-label="Mana curve table">
        <tbody>
          <tr>
            <th className="w-16 text-left font-normal">MV</th>
            {analysis.curve.map((b) => (
              <td key={b.label}>{b.label}</td>
            ))}
          </tr>
          <tr className="text-ink-2">
            <th className="text-left font-normal">Cards</th>
            {analysis.curve.map((b) => (
              <td key={b.label} className="tnum">
                {b.all}
                {b.creatures > 0 && <span className="text-ink-3"> ({b.creatures}c)</span>}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function SourceList({ title, lines, empty }: { title: string; lines: ManaSourceLine[]; empty?: string }) {
  if (lines.length === 0 && !empty) return null;
  return (
    <div>
      <div className="text-[11px] font-semibold text-ink-2">{title}</div>
      {lines.length === 0 ? (
        <div className="text-xs text-ink-3">{empty}</div>
      ) : (
        <ul className="text-xs text-ink">
          {lines.map((l) => (
            <li key={l.name}>
              {l.quantity}× {l.name}
              {l.produces && <span className="text-ink-3"> · {l.produces === 'any' ? 'any color' : l.produces.split('').join('/')}</span>}
              {l.conditional && <span className="text-ink-3"> (conditional)</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Descriptive analysis of a deck list (spec 10.2). Counts only; Forge decides what works in a game. */
export function DeckAnalysisPanel({ analysis, compact }: { analysis: Analysis; compact?: boolean }) {
  // Colors the deck asks for or its lands make (colorless only when something produces it).
  const colorRows = [...COLORS, 'C' as const].filter((c) =>
    c === 'C' ? analysis.sources.byColor.C.lands + analysis.sources.byColor.C.nonlands > 0 : analysis.pips[c] > 0 || analysis.sources.byColor[c].lands > 0,
  );
  const roles = Object.entries(analysis.roles).sort((a, b) => b[1] - a[1]);
  const hand = analysis.openingHand.lands;
  return (
    <div className="space-y-5">
      <div className={cx('grid gap-2', compact ? 'grid-cols-3' : 'grid-cols-3 md:grid-cols-6')}>
        <MiniStat label="Main deck" value={num(analysis.mainCount)} detail={analysis.sideboardCount ? `+${analysis.sideboardCount} side` : undefined} />
        <MiniStat label="Lands" value={num(analysis.landCount)} detail={`${analysis.sources.manaLands} make mana`} />
        <MiniStat label="Nonland" value={num(analysis.nonlandCount)} detail={`${analysis.creatureCount} creatures`} />
        <MiniStat label="Avg. mana value" value={Number.isFinite(analysis.averageManaValue) ? num(analysis.averageManaValue, 2) : '—'} detail="nonland cards" />
        <MiniStat label="Early plays" value={num(analysis.earlyPlays)} detail="mana value ≤ 2" />
        <MiniStat
          label="2+ mana lands"
          value={Number.isFinite(analysis.openingHand.twoManaLands) ? pct(analysis.openingHand.twoManaLands, 0) : '—'}
          detail="in opening seven"
        />
      </div>

      <div>
        <div className="mb-1 text-xs font-semibold text-ink-2">Mana curve</div>
        <CurveChart analysis={analysis} />
      </div>

      <div className={cx('grid gap-5', !compact && 'md:grid-cols-2')}>
        <div>
          <div className="mb-1 text-xs font-semibold text-ink-2">Colors: symbols vs sources</div>
          {colorRows.length === 0 ? (
            <div className="text-xs text-ink-3">No colored costs or sources.</div>
          ) : (
            <table className="w-full text-xs">
              <thead className="text-ink-3">
                <tr>
                  <th className="py-1 text-left font-normal">Color</th>
                  <th className="py-1 text-right font-normal" title="Colored mana symbols in nonland costs">
                    Symbols
                  </th>
                  <th className="py-1 text-right font-normal" title="Copies of lands that can produce the color">
                    Land sources
                  </th>
                  <th className="py-1 text-right font-normal" title="Copies of mana rocks and creatures that can produce the color">
                    Other sources
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {colorRows.map((c) => {
                  const pips = c === 'C' ? null : analysis.pips[c];
                  const src = analysis.sources.byColor[c];
                  const thin = pips !== null && pips > 0 && src.lands === 0;
                  return (
                    <tr key={c}>
                      <td className="py-1 text-ink">{COLOR_NAMES[c]}</td>
                      <td className="tnum py-1 text-right text-ink">{pips === null ? '—' : num(pips, pips % 1 ? 1 : 0)}</td>
                      <td className="tnum py-1 text-right text-ink">
                        {src.lands}
                        {thin && (
                          <span className="ml-1 text-warning" title="Colored symbols but no land produces this color">
                            ! none
                          </span>
                        )}
                      </td>
                      <td className="tnum py-1 text-right text-ink">{src.nonlands}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="mt-1 text-[11px] text-ink-3">“Any color” sources count for every color; conditional ones (such as Fellwar Stone) are not counted.</div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold text-ink-2">Mana sources</div>
          <div className="text-xs text-ink">{analysis.sources.manaLands} lands with a mana ability</div>
          <SourceList title="Lands without a mana ability" lines={analysis.sources.otherLands} />
          <SourceList title="Mana rocks" lines={analysis.sources.rocks} />
          <SourceList title="Mana creatures" lines={analysis.sources.creatures} />
          <SourceList title="Rituals (one-shot, not counted as sources)" lines={analysis.sources.rituals} />
        </div>
      </div>

      <div className={cx('grid gap-5', !compact && 'md:grid-cols-2')}>
        <div>
          <div className="mb-1 text-xs font-semibold text-ink-2">Opening seven: lands in hand</div>
          {hand.length === 0 ? (
            <div className="text-xs text-ink-3">Needs at least seven cards.</div>
          ) : (
            <table className="w-full text-center text-xs" aria-label="Probability of each land count in the opening hand">
              <tbody>
                <tr className="text-ink-3">
                  <th className="w-16 text-left font-normal">Lands</th>
                  {hand.map((_, k) => (
                    <td key={k}>{k}</td>
                  ))}
                </tr>
                <tr className="text-ink">
                  <th className="text-left font-normal text-ink-3">Chance</th>
                  {hand.map((p, k) => (
                    <td key={k} className="tnum">
                      {p < 0.0005 ? '<0.1%' : pct(p, p < 0.1 ? 1 : 0)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          )}
          <div className="mt-1 text-[11px] text-ink-3">Exact hypergeometric probabilities for the first seven cards, before mulligans.</div>
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold text-ink-2">Roles</div>
          {roles.length === 0 ? (
            <div className="text-xs text-ink-3">No tagged roles.</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {roles.map(([role, n]) => (
                <span key={role} className="rounded-full border border-line px-2 py-0.5 text-xs text-ink">
                  {ROLE_LABELS[role as CardRole] ?? role} <span className="tnum text-ink-2">{n}</span>
                </span>
              ))}
            </div>
          )}
          <div className="mt-1 text-[11px] text-ink-3">Tags come from Forge's card scripts, curated lists and your edits. A card can have several.</div>
        </div>
      </div>

      {analysis.unknownCards.length > 0 && (
        <div className="text-xs text-ink-3">Not in the catalog (left out of the analysis): {analysis.unknownCards.join(', ')}</div>
      )}
    </div>
  );
}
