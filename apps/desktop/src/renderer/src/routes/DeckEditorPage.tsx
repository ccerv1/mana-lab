import { analyzeDeck, checkDeckRules, DEFAULT_DECK_RULES, type DeckRuleProblem } from '@mana-lab/analytics';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { CardSummary, DeckAvailabilityLine } from '../../../shared/api';
import { CardDrawer } from '../components/CardDrawer';
import { CardSearch } from '../components/CardSearch';
import { DeckAnalysisPanel } from '../components/DeckAnalysis';
import { ManaCost } from '../components/ManaCost';
import { Badge, Banner, Button, Card, cx, Field, inputClass, Modal, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { deckInfo, draftKey, draftText, GROUP_ORDER, groupOf, lineKey, linesFromVersion, type DraftLine } from '../lib/deck';
import { errorMessage } from '../lib/format';
import { keys, useCard, useLookup, useSettings, useVersion } from '../lib/queries';
import { navigate, useRouter } from '../lib/router';

function PrintingSelect({ line, onChange }: { line: DraftLine; onChange: (setCode?: string, collectorNumber?: string) => void }) {
  const [active, setActive] = useState(false);
  const card = useCard(active ? line.name : null);
  const value = line.setCode ? `${line.setCode}|${line.collectorNumber ?? ''}` : '';
  const printings = (card.data?.printings ?? []).filter((p) => p.setCode !== '*');
  const known = printings.some((p) => `${p.setCode}|${p.collectorNumber}` === value);
  return (
    <select
      aria-label={`Printing of ${line.name}`}
      title="Printing"
      className="h-6 w-[4.5rem] shrink-0 rounded border border-line bg-surface-2 px-1 text-[11px] text-ink-2"
      value={value}
      onMouseEnter={() => setActive(true)}
      onFocus={() => setActive(true)}
      onChange={(e) => {
        const [set, cn] = e.target.value.split('|');
        onChange(set || undefined, cn || undefined);
      }}
    >
      <option value="">Any</option>
      {value && !known && <option value={value}>{line.setCode}{line.collectorNumber ? ` #${line.collectorNumber}` : ''}</option>}
      {printings.map((p) => (
        <option key={p.id} value={`${p.setCode}|${p.collectorNumber}`}>
          {p.setCode} #{p.collectorNumber} · {p.setName ?? ''} ({p.releaseDate?.slice(0, 4) ?? '?'}){p.owned ? ` · ${p.owned} owned` : ''}
        </option>
      ))}
    </select>
  );
}

function AvailabilityStatus({ line }: { line: DeckAvailabilityLine }) {
  if (line.missing > 0) return <Badge tone="critical">Missing {line.missing}</Badge>;
  if (line.sharedConflict)
    return (
      <Badge tone="warning" title={`Also used by ${line.otherDecks.map((d) => `${d.deckName} (${d.quantity})`).join(', ')}`}>
        Shared
      </Badge>
    );
  return <Badge tone="good">Owned</Badge>;
}

export function AvailabilityTable({ lines, lookup }: { lines: DeckAvailabilityLine[]; lookup: Record<string, CardSummary> | undefined }) {
  const [basics, setBasics] = useState(false);
  const isBasic = (name: string) => lookup?.[name]?.isBasicLand ?? false;
  const shown = lines.filter((l) => basics || !isBasic(l.name) || l.owned > 0);
  const missing = shown.reduce((n, l) => n + l.missing, 0);
  const shared = shown.filter((l) => l.sharedConflict).length;
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
        {missing === 0 && shared === 0 ? (
          <Badge tone="good">Buildable from your collection</Badge>
        ) : (
          <>
            {missing > 0 && <Badge tone="critical">{missing} card(s) missing</Badge>}
            {shared > 0 && <Badge tone="warning">{shared} card(s) shared with other decks</Badge>}
          </>
        )}
        <label className="ml-auto inline-flex items-center gap-1.5">
          <input type="checkbox" checked={basics} onChange={(e) => setBasics(e.target.checked)} /> Include unrecorded basic lands
        </label>
      </div>
      <table className="w-full text-xs" aria-label="Collection availability">
        <thead className="text-ink-3">
          <tr>
            <th className="py-1 text-left font-normal">Card</th>
            <th className="py-1 text-right font-normal">Need</th>
            <th className="py-1 text-right font-normal">Own</th>
            <th className="py-1 text-right font-normal" title="Copies the other active decks also use">
              Other decks
            </th>
            <th className="py-1 text-right font-normal">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {shown.map((l) => (
            <tr key={l.name}>
              <td className="py-1 text-ink">{l.name}</td>
              <td className="tnum py-1 text-right text-ink">{l.needed}</td>
              <td className="tnum py-1 text-right text-ink">{l.owned}</td>
              <td className="tnum py-1 text-right text-ink-2" title={l.otherDecks.map((d) => `${d.deckName}: ${d.quantity}`).join('\n')}>
                {l.neededElsewhere || ''}
              </td>
              <td className="py-1 text-right">
                <AvailabilityStatus line={l} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RuleProblems({ problems }: { problems: DeckRuleProblem[] }) {
  if (problems.length === 0) return <Badge tone="good">Meets your house rules</Badge>;
  return (
    <ul className="space-y-1 text-xs" aria-label="House rule problems">
      {problems.map((p, i) => (
        <li key={i} className="flex items-start gap-1.5 text-ink">
          <span aria-hidden className="text-warning">
            !
          </span>
          {p.message}
        </li>
      ))}
    </ul>
  );
}

type Tab = 'analysis' | 'collection' | 'rules';

export function DeckEditorPage({ deckId, versionId, notice: initialNotice }: { deckId?: string; versionId?: string; notice?: string }) {
  const deck = useQuery({ queryKey: keys.deck(deckId ?? ''), queryFn: () => api.decks.get({ deckId: deckId! }), enabled: !!deckId });
  const baseId = versionId ?? deck.data?.versions[0]?.id;
  const base = useVersion(baseId);
  const settings = useSettings();
  const [lines, setLines] = useState<DraftLine[] | null>(deckId ? null : []);
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [tab, setTab] = useState<Tab>('analysis');
  const [drawer, setDrawer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchName, setBranchName] = useState('');

  useEffect(() => {
    if (base.data && loadedFrom !== base.data.version.id) {
      setLines(linesFromVersion(base.data.cards));
      setLoadedFrom(base.data.version.id);
    }
  }, [base.data, loadedFrom]);

  const draft = lines ?? [];
  const lookup = useLookup(draft.map((l) => l.name));
  const info = useMemo(() => deckInfo(draft, lookup.data), [draft, lookup.data]);
  const analysis = useMemo(() => analyzeDeck(info), [info]);
  const rules = settings.data?.deckRules ?? DEFAULT_DECK_RULES;
  const problems = useMemo(() => checkDeckRules(info, rules), [info, rules]);
  const byCard = useMemo(() => {
    const m = new Map<string, DeckRuleProblem[]>();
    for (const p of problems) if (p.card) m.set(p.card.toLowerCase(), [...(m.get(p.card.toLowerCase()) ?? []), p]);
    return m;
  }, [problems]);
  const totals = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of draft) m.set(l.name, (m.get(l.name) ?? 0) + l.quantity);
    return [...m.entries()].filter(([, q]) => q > 0).map(([n, quantity]) => ({ name: n, quantity }));
  }, [draft]);
  const availability = useQuery({
    queryKey: ['availability', 'draft', deckId ?? null, JSON.stringify(totals)],
    queryFn: () => api.collection.draftAvailability({ deckId: deckId ?? null, cards: totals }),
    enabled: totals.length > 0,
    placeholderData: (prev) => prev,
  });
  const availByName = useMemo(() => new Map((availability.data ?? []).map((a) => [a.name.toLowerCase(), a])), [availability.data]);

  const dirty = lines !== null && (base.data ? draftKey(draft) !== draftKey(linesFromVersion(base.data.cards)) : draft.length > 0);
  const deckName = deck.data?.deck.name ?? (name.trim() || 'New deck');

  const update = (fn: (ls: DraftLine[]) => DraftLine[]) => setLines((ls) => fn(ls ?? []));
  const merge = (ls: DraftLine[]): DraftLine[] => {
    const out: DraftLine[] = [];
    const idx = new Map<string, number>();
    for (const l of ls) {
      if (l.quantity <= 0) continue;
      const k = lineKey(l);
      const at = idx.get(k);
      if (at === undefined) {
        idx.set(k, out.length);
        out.push({ ...l });
      } else out[at]!.quantity += l.quantity;
    }
    return out;
  };
  const add = (cardName: string, zone: 'main' | 'sideboard', n = 1) =>
    update((ls) => {
      const i = ls.findIndex((l) => l.zone === zone && l.name.toLowerCase() === cardName.toLowerCase());
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: l.quantity + n } : l));
      return [...ls, { name: cardName, quantity: n, zone }];
    });
  const setQty = (key: string, q: number) => update((ls) => merge(ls.map((l) => (lineKey(l) === key ? { ...l, quantity: Math.max(0, Math.min(999, q)) } : l))));
  const move = (key: string, zone: 'main' | 'sideboard') => update((ls) => merge(ls.map((l) => (lineKey(l) === key ? { ...l, zone } : l))));
  const setPrinting = (key: string, setCode?: string, collectorNumber?: string) =>
    update((ls) =>
      merge(
        ls.map((l) => {
          if (lineKey(l) !== key) return l;
          const next: DraftLine = { name: l.name, quantity: l.quantity, zone: l.zone };
          if (setCode) {
            next.setCode = setCode;
            if (collectorNumber) next.collectorNumber = collectorNumber;
          }
          return next;
        }),
      ),
    );

  const fail = (e: unknown) => setError(errorMessage(e));
  const forgeVerdict = (v: { valid: boolean; problems: string[] } | null) =>
    v === null ? 'Forge could not check it (engine unavailable).' : v.valid ? 'Forge accepts it for Constructed play.' : `Forge reported: ${v.problems.join('; ')}`;
  const save = useMutation({
    mutationFn: async () => {
      if (deckId) {
        const r = await api.decks.saveVersion({ deckId, text: draftText(deckName, draft), notes: notes.trim() || undefined });
        return { deckId, versionId: r.version.id, message: r.created ? `Saved as version ${r.version.versionNumber}. ${forgeVerdict(r.validation)}` : 'No changes: the list matches the latest version.' };
      }
      return createDeck(name.trim());
    },
    onError: fail,
    onSuccess: (r) => {
      setNotes('');
      useRouter.getState().replace({ name: 'deck-edit', deckId: r.deckId, versionId: r.versionId, notice: r.message });
      setNotice(r.message);
    },
  });
  const createDeck = async (newName: string) => {
    const r = await api.decks.importText({ text: draftText(newName, draft), name: newName });
    const first = r.imported[0];
    if (!first) throw new Error(r.errors.map((e) => e.message).join('; ') || 'The deck could not be created.');
    return { deckId: first.deck.id, versionId: first.version.id, message: `Created “${first.deck.name}”. ${forgeVerdict(first.validation)}` };
  };
  const branch = useMutation({
    mutationFn: () => createDeck(branchName.trim()),
    onError: fail,
    onSuccess: (r) => {
      setBranchOpen(false);
      navigate({ name: 'deck-edit', deckId: r.deckId, versionId: r.versionId, notice: r.message });
    },
  });

  if (deckId && (deck.isLoading || lines === null)) return <Spinner label="Loading deck…" />;
  if (deckId && !deck.data) return <Banner tone="critical">Deck not found.</Banner>;

  const groups = new Map<string, DraftLine[]>();
  for (const l of draft) {
    const g = groupOf(lookup.data?.[l.name]?.typeLine, l.zone);
    groups.set(g, [...(groups.get(g) ?? []), l]);
  }
  const sortedGroups = [...groups.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
  const deckProblems = problems.filter((p) => !p.card);
  const inDeck = (n: string, zone: 'main' | 'sideboard') => draft.filter((l) => l.zone === zone && l.name.toLowerCase() === n.toLowerCase()).reduce((s, l) => s + l.quantity, 0);
  const savedVersion = base.data?.version;
  const latestId = deck.data?.versions[0]?.id;

  return (
    <>
      <PageHeader
        title={deckId ? `Edit ${deckName}` : 'New deck'}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {savedVersion ? `Based on version ${savedVersion.versionNumber}${savedVersion.id !== latestId ? ' (not the latest)' : ''}` : 'Not saved yet'}
            {dirty ? <Badge tone="info">Unsaved changes</Badge> : savedVersion && <span className="text-ink-3">· no changes</span>}
          </span>
        }
        actions={
          <>
            {deckId && (
              <Button
                variant="ghost"
                onClick={() => {
                  if (!dirty || window.confirm('Discard unsaved changes?')) navigate({ name: 'deck', deckId, ...(savedVersion ? { versionId: savedVersion.id } : {}) });
                }}
              >
                {dirty ? 'Discard' : 'Close'}
              </Button>
            )}
            <Button
              disabled={draft.length === 0}
              onClick={() => {
                setBranchName(`${deckName} (variant)`);
                setBranchOpen(true);
              }}
            >
              Save as new deck…
            </Button>
            <Button
              variant="primary"
              disabled={dirty || !savedVersion}
              title={dirty ? 'Save the changes first: experiments always use a saved version' : undefined}
              onClick={() => deckId && savedVersion && navigate({ name: 'new-experiment', deckAId: deckId, deckVersionAId: savedVersion.id })}
            >
              Simulate…
            </Button>
          </>
        }
      />
      {error && (
        <Banner tone="critical" onClose={() => setError(null)}>
          {error}
        </Banner>
      )}
      {notice && (
        <Banner tone="good" onClose={() => setNotice(null)}>
          {notice}
        </Banner>
      )}

      <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_380px]">
        <Card title="Add cards" className="flex h-[calc(100vh-10rem)] min-h-[420px] flex-col lg:sticky lg:top-0 [&>div]:flex [&>div]:min-h-0 [&>div]:flex-1 [&>div]:flex-col">
          <CardSearch
            compact
            onOpen={(r) => setDrawer(r.name)}
            action={(r) => {
              const n = inDeck(r.name, 'main');
              const sb = inDeck(r.name, 'sideboard');
              return (
                <>
                  {(n > 0 || sb > 0) && (
                    <span className="tnum text-[11px] text-ink-2" title="Copies in this draft (main / sideboard)">
                      {n}
                      {sb ? `+${sb}` : ''}
                    </span>
                  )}
                  <Button size="sm" aria-label={`Add ${r.name} to main deck`} title="Add to main deck" onClick={() => add(r.name, 'main')}>
                    +
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Add ${r.name} to sideboard`} title="Add to sideboard" onClick={() => add(r.name, 'sideboard')}>
                    SB
                  </Button>
                </>
              );
            }}
          />
        </Card>

        <div className="min-w-0 space-y-4">
          <Card>
            <div className="flex flex-wrap items-end gap-3">
              {!deckId && (
                <div className="min-w-48 flex-1">
                  <Field label="Deck name">
                    <input aria-label="Deck name" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mono Blue Tempo" />
                  </Field>
                </div>
              )}
              <div className="min-w-48 flex-[2]">
                <Field label={deckId ? 'What changed?' : 'Notes'}>
                  <input aria-label="Version notes" className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. +1 Island, −1 Twiddle" />
                </Field>
              </div>
              <Button
                variant="primary"
                disabled={save.isPending || analysis.mainCount === 0 || (deckId ? !dirty : !name.trim())}
                onClick={() => save.mutate()}
              >
                {save.isPending ? 'Saving…' : deckId ? 'Save new version' : 'Create deck'}
              </Button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className={cx('tnum font-medium', analysis.mainCount < rules.minMainDeck ? 'text-warning' : 'text-ink')}>
                {analysis.mainCount} / {rules.minMainDeck} main
              </span>
              <span className="text-ink-3">·</span>
              <span className="tnum text-ink-2">{analysis.sideboardCount} sideboard</span>
              <span className="text-ink-3">·</span>
              <span className="tnum text-ink-2">{analysis.landCount} lands</span>
              {deckProblems.map((p, i) => (
                <Badge key={i} tone="warning">
                  {p.message}
                </Badge>
              ))}
              {problems.length > deckProblems.length && <Badge tone="warning">{problems.length - deckProblems.length} card problem(s)</Badge>}
              {(availability.data ?? []).some((a) => a.missing > 0 && !(lookup.data?.[a.name]?.isBasicLand && a.owned === 0)) && <Badge tone="critical">Cards missing from collection</Badge>}
            </div>
            <div className="mt-1 text-[11px] text-ink-3">Saving creates a new immutable version and asks Forge to validate it. Earlier versions and their results never change.</div>
          </Card>

          <Card title="Deck list">
            {draft.length === 0 ? (
              <div className="py-8 text-center text-sm text-ink-2">Search for cards on the left and add them with + (main deck) or SB (sideboard).</div>
            ) : (
              <div className="space-y-4">
                {sortedGroups.map(([group, list]) => (
                  <div key={group}>
                    <div className="mb-1 flex items-baseline justify-between border-b border-line pb-1 text-xs font-semibold text-ink-2">
                      <span>{group}</span>
                      <span className="tnum">{list.reduce((n, l) => n + l.quantity, 0)}</span>
                    </div>
                    <ul aria-label={group}>
                      {list.map((l) => {
                        const k = lineKey(l);
                        const meta = lookup.data?.[l.name];
                        const cardProblems = byCard.get(l.name.toLowerCase()) ?? [];
                        const avail = availByName.get(l.name.toLowerCase());
                        return (
                          <li key={k} className="flex items-center gap-1.5 py-0.5" data-testid="deck-line">
                            <div className="flex shrink-0 items-center">
                              <button type="button" aria-label={`Remove one ${l.name}`} className="h-6 w-6 rounded text-ink-2 hover:bg-surface-3 hover:text-ink" onClick={() => setQty(k, l.quantity - 1)}>
                                −
                              </button>
                              <span className="tnum w-6 text-center text-sm text-ink" aria-label={`${l.quantity} copies`}>
                                {l.quantity}
                              </span>
                              <button type="button" aria-label={`Add one ${l.name}`} className="h-6 w-6 rounded text-ink-2 hover:bg-surface-3 hover:text-ink" onClick={() => setQty(k, l.quantity + 1)}>
                                +
                              </button>
                            </div>
                            <button type="button" className={cx('min-w-0 flex-1 truncate text-left text-sm hover:underline', meta ? 'text-ink' : 'text-ink-2 italic')} onClick={() => setDrawer(l.name)} title={meta ? (meta.typeLine ?? undefined) : 'Not in the catalog'}>
                              {l.name}
                            </button>
                            {cardProblems.length > 0 && (
                              <span className="shrink-0 text-xs font-semibold text-warning" title={cardProblems.map((p) => p.message).join('\n')}>
                                <span aria-hidden>!</span>
                                <span className="sr-only">breaks a house rule</span>
                              </span>
                            )}
                            {avail && avail.missing > 0 && !(meta?.isBasicLand && avail.owned === 0) && (
                              <span className="shrink-0 text-xs text-critical" title={`Missing from your collection: you own ${avail.owned} of ${avail.needed}`}>
                                <span aria-hidden>✕</span>
                                <span className="sr-only">missing from your collection</span>
                              </span>
                            )}
                            <ManaCost cost={meta?.manaCost} />
                            <PrintingSelect line={l} onChange={(s, c) => setPrinting(k, s, c)} />
                            <button
                              type="button"
                              className="h-6 w-8 shrink-0 rounded text-[11px] text-ink-3 hover:bg-surface-3 hover:text-ink"
                              title={l.zone === 'main' ? 'Move to sideboard' : 'Move to main deck'}
                              aria-label={l.zone === 'main' ? `Move ${l.name} to sideboard` : `Move ${l.name} to main deck`}
                              onClick={() => move(k, l.zone === 'main' ? 'sideboard' : 'main')}
                            >
                              {l.zone === 'main' ? '→SB' : '→MB'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
                <div className="border-t border-line pt-2 text-[11px] text-ink-3">
                  <span className="text-critical">✕</span> missing from your collection · <span className="text-warning">!</span> breaks a house rule (hover for details) · printing “Any” lets Forge choose the art
                </div>
              </div>
            )}
          </Card>
        </div>

        <div className="min-w-0 lg:col-span-2 xl:col-span-1">
          <Card>
            <div role="tablist" className="-mx-4 -mt-4 mb-4 flex border-b border-line px-2">
              {(
                [
                  ['analysis', 'Analysis'],
                  ['collection', 'Collection'],
                  ['rules', `House rules${problems.length ? ` (${problems.length})` : ''}`],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  role="tab"
                  type="button"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={cx('border-b-2 px-3 py-2 text-sm', tab === t ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-2 hover:text-ink')}
                >
                  {label}
                </button>
              ))}
            </div>
            {tab === 'analysis' && <DeckAnalysisPanel analysis={analysis} compact />}
            {tab === 'collection' &&
              (totals.length === 0 ? (
                <div className="text-sm text-ink-2">Add cards to see what your collection covers.</div>
              ) : availability.data ? (
                <AvailabilityTable lines={availability.data} lookup={lookup.data} />
              ) : (
                <Spinner />
              ))}
            {tab === 'rules' && (
              <div className="space-y-3">
                <RuleProblems problems={problems} />
                <div className="text-[11px] text-ink-3">
                  Your house rules: at least {rules.minMainDeck} cards{rules.maxMainDeck ? `, at most ${rules.maxMainDeck}` : ''}; up to {rules.maxCopies} copies (basic lands and cards that say so are exempt, per Forge's card data)
                  {rules.maxSideboard !== null ? `; sideboard up to ${rules.maxSideboard}` : ''}
                  {rules.allowedSets ? `; sets ${rules.allowedSets.join(' ')}` : ''}. Change them in Settings. Forge's own Constructed validation runs when you save.
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>

      <CardDrawer name={drawer} onClose={() => setDrawer(null)} />

      <Modal open={branchOpen} onOpenChange={setBranchOpen} title="Save as a new deck" description="Creates a separate deck from this list (a branch). The current deck is not changed.">
        <div className="space-y-3">
          <Field label="New deck name">
            <input className={inputClass} value={branchName} onChange={(e) => setBranchName(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setBranchOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!branchName.trim() || branch.isPending || analysis.mainCount === 0} onClick={() => branch.mutate()}>
              Create deck
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
