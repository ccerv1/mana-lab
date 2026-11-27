import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import type { CardSearchInput, CatalogCardRow } from '../../../shared/api';
import { api } from '../lib/api';
import { num } from '../lib/format';
import { keys, useCatalog, useSets } from '../lib/queries';
import { ManaCost } from './ManaCost';
import { Button, cx, inputClass, Spinner } from './ui';

const COLOR_CHIPS = [
  { key: 'W', label: 'White' },
  { key: 'U', label: 'Blue' },
  { key: 'B', label: 'Black' },
  { key: 'R', label: 'Red' },
  { key: 'G', label: 'Green' },
  { key: 'C', label: 'Colorless' },
] as const;

const TYPES = ['Creature', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Land', 'Planeswalker'] as const;

export function CatalogNotice() {
  const { data } = useCatalog();
  if (!data || data.state === 'ready') return null;
  return (
    <div role="status" className="mb-4 rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-sm text-ink">
      {data.state === 'building' ? (
        <span className="inline-flex items-center gap-2">
          <Spinner /> Building the card catalog from Forge… {data.total ? `${Math.round((data.done / data.total) * 100)}%` : ''}
        </span>
      ) : data.state === 'error' ? (
        <span>The card catalog could not be built: {data.message}</span>
      ) : (
        <span>The card catalog will be built from Forge once the engine is ready.</span>
      )}
    </div>
  );
}

function useDebounced<T>(value: T, ms = 200): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Catalog search with filters. The caller decides what each row offers (add, open, ...). */
export function CardSearch({
  initial,
  action,
  onOpen,
  compact,
}: {
  initial?: Partial<CardSearchInput>;
  action?: (row: CatalogCardRow) => ReactNode;
  onOpen?: (row: CatalogCardRow) => void;
  compact?: boolean;
}) {
  const [text, setText] = useState(initial?.text ?? '');
  const [textIn, setTextIn] = useState<'name' | 'all'>(initial?.textIn ?? 'name');
  const [colors, setColors] = useState<string[]>(initial?.colors ?? []);
  const [colorMode, setColorMode] = useState<'subset' | 'exact' | 'any'>(initial?.colorMode ?? 'subset');
  const [type, setType] = useState<string>(initial?.type ?? '');
  const [setCode, setSetCode] = useState<string>(initial?.setCode ?? '');
  const [ownership, setOwnership] = useState<CardSearchInput['ownership']>(initial?.ownership ?? 'all');
  const [sort, setSort] = useState<CardSearchInput['sort']>(initial?.sort ?? 'name');
  const [limit, setLimit] = useState(50);
  const catalog = useCatalog();
  const sets = useSets();
  const query: CardSearchInput = {
    text: useDebounced(text) || undefined,
    textIn,
    colors: colors.length ? (colors as CardSearchInput['colors']) : undefined,
    colorMode,
    type: (type || undefined) as CardSearchInput['type'],
    setCode: setCode || undefined,
    ownership,
    sort,
    limit,
  };
  const results = useQuery({
    queryKey: keys.search(query),
    queryFn: () => api.cards.search(query),
    enabled: catalog.data?.state === 'ready',
    placeholderData: (prev) => prev,
  });

  return (
    <div className="flex min-h-0 flex-col">
      <div className="space-y-2">
        <div className="flex gap-2">
          <input
            aria-label="Search cards"
            className={inputClass}
            placeholder={textIn === 'name' ? 'Card name…' : 'Name, type or rules text…'}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setLimit(50);
            }}
          />
          <select aria-label="Search in" className={`${inputClass} w-32`} value={textIn} onChange={(e) => setTextIn(e.target.value as 'name' | 'all')}>
            <option value="name">Name</option>
            <option value="all">All text</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {COLOR_CHIPS.map((c) => {
            const on = colors.includes(c.key);
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                title={c.label}
                onClick={() => setColors(on ? colors.filter((x) => x !== c.key) : [...colors, c.key])}
                className={cx(
                  'h-7 w-7 rounded-full border text-xs font-semibold',
                  on ? 'border-accent bg-accent-solid text-white' : 'border-line-strong bg-surface-2 text-ink-2 hover:text-ink',
                )}
              >
                {c.key}
              </button>
            );
          })}
          <select aria-label="Color match" className={`${inputClass} h-7 w-auto text-xs`} value={colorMode} onChange={(e) => setColorMode(e.target.value as typeof colorMode)}>
            <option value="subset">Within these colors</option>
            <option value="exact">Exactly these</option>
            <option value="any">Any of these</option>
          </select>
        </div>
        <div className={cx('grid gap-2', compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4')}>
          <select aria-label="Card type" className={`${inputClass} h-8 text-xs`} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Any type</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <select aria-label="Set" className={`${inputClass} h-8 text-xs`} value={setCode} onChange={(e) => setSetCode(e.target.value)}>
            <option value="">Any set</option>
            {(sets.data ?? []).map((s) => (
              <option key={s.code} value={s.code}>
                {s.name} ({s.releaseDate?.slice(0, 4) ?? '?'})
              </option>
            ))}
          </select>
          <select aria-label="Ownership" className={`${inputClass} h-8 text-xs`} value={ownership} onChange={(e) => setOwnership(e.target.value as CardSearchInput['ownership'])}>
            <option value="all">All cards</option>
            <option value="owned">In my collection</option>
            <option value="available">Owned, not all in decks</option>
            <option value="missing">Needed by decks, not owned</option>
          </select>
          <select aria-label="Sort" className={`${inputClass} h-8 text-xs`} value={sort} onChange={(e) => setSort(e.target.value as CardSearchInput['sort'])}>
            <option value="name">Sort by name</option>
            <option value="manaValue">Sort by mana value</option>
            <option value="owned">Sort by owned</option>
          </select>
        </div>
      </div>

      <div className="mt-3 text-xs text-ink-3">{results.data ? `${num(results.data.total)} card${results.data.total === 1 ? '' : 's'}` : catalog.data?.state === 'ready' ? '' : 'Catalog not ready'}</div>
      <ul className="mt-1 min-h-0 flex-1 divide-y divide-line overflow-y-auto" aria-label="Search results">
        {(results.data?.rows ?? []).map((r) => (
          <li key={r.id} className="flex items-center gap-2 py-1.5">
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpen?.(r)}>
              <div className="flex items-center gap-2">
                <span className="truncate text-sm text-ink">{r.name}</span>
                <ManaCost cost={r.manaCost} />
              </div>
              <div className="truncate text-xs text-ink-3">
                {r.typeLine}
                {r.owned > 0 && (
                  <span className="text-ink-2" title={`${r.owned} owned · ${r.required} used by your decks`}>
                    {' · '}
                    {r.owned} owned{r.required > r.owned ? `, ${r.required} in decks` : ''}
                  </span>
                )}
              </div>
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              {action?.(r)}
            </div>
          </li>
        ))}
      </ul>
      {results.data && results.data.rows.length < results.data.total && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setLimit(limit + 50)}>
          Show more
        </Button>
      )}
    </div>
  );
}
