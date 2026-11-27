import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { CollectionImportResult } from '../../../shared/api';
import { CardDrawer } from '../components/CardDrawer';
import { CardSearch } from '../components/CardSearch';
import { Badge, Banner, Button, Card, cx, EmptyState, Field, inputClass, Modal, PageHeader, Spinner, Stat } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, num } from '../lib/format';
import { keys, useCatalog, useCollectionSummary, useConflicts } from '../lib/queries';
import { navigate } from '../lib/router';

type Tab = 'owned' | 'browse' | 'conflicts';

function ImportReport({ result }: { result: CollectionImportResult }) {
  const errors = [...result.parseErrors, ...result.errors];
  return (
    <div className="space-y-2 text-sm">
      <div className="text-ink">
        Added {num(result.added)} card(s) across {num(result.cards)} distinct card(s){result.format ? ` from a ${result.format === 'csv' ? 'CSV file' : 'text list'}` : ''}.
      </div>
      {errors.length > 0 && (
        <div>
          <div className="mb-1 flex items-center gap-2">
            <Badge tone="warning">{errors.length} line(s) not imported</Badge>
          </div>
          <ul className="max-h-48 overflow-y-auto rounded-md border border-line p-2 font-mono text-xs text-ink-2">
            {errors.slice(0, 200).map((e, i) => (
              <li key={i}>
                line {e.line}: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function OwnedTable({ onOpen }: { onOpen: (name: string) => void }) {
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [location, setLocation] = useState('');
  const [limit, setLimit] = useState(200);
  const summary = useCollectionSummary();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 200);
    return () => clearTimeout(t);
  }, [text]);
  const q = { text: debounced || undefined, location: location || undefined, limit };
  const entries = useQuery({ queryKey: keys.collection(q), queryFn: () => api.collection.entries(q), placeholderData: (p) => p });
  const update = useMutation({ mutationFn: (v: { id: string; quantity: number }) => api.collection.update(v) });
  const remove = useMutation({ mutationFn: (id: string) => api.collection.remove({ id }) });

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <input aria-label="Filter collection" className={`${inputClass} max-w-xs`} placeholder="Filter by name…" value={text} onChange={(e) => setText(e.target.value)} />
        {(summary.data?.locations.length ?? 0) > 0 && (
          <select aria-label="Location" className={`${inputClass} w-48`} value={location} onChange={(e) => setLocation(e.target.value)}>
            <option value="">All locations</option>
            {summary.data!.locations.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        )}
      </div>
      {entries.data && entries.data.total === 0 ? (
        <div className="py-6 text-center text-sm text-ink-2">{debounced || location ? 'No matching cards.' : 'No cards recorded yet.'}</div>
      ) : (
        <table className="w-full text-sm" aria-label="Collection entries">
          <thead className="text-xs text-ink-3">
            <tr className="border-b border-line">
              <th className="py-1.5 text-left font-normal">Card</th>
              <th className="py-1.5 text-left font-normal">Printing</th>
              <th className="py-1.5 text-left font-normal">Condition</th>
              <th className="py-1.5 text-left font-normal">Location</th>
              <th className="py-1.5 text-right font-normal">Quantity</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {(entries.data?.rows ?? []).map((e) => (
              <tr key={e.id}>
                <td className="py-1">
                  <button type="button" className="text-left text-ink hover:underline" onClick={() => onOpen(e.name)}>
                    {e.name}
                  </button>
                  <div className="text-[11px] text-ink-3">{e.typeLine}</div>
                </td>
                <td className="py-1 text-xs text-ink-2">{e.setCode === '*' ? <span className="text-ink-3">not recorded</span> : `${e.setName ?? e.setCode} #${e.collectorNumber}`}</td>
                <td className="py-1 text-xs text-ink-2">{e.condition}</td>
                <td className="py-1 text-xs text-ink-2">{e.location}</td>
                <td className="py-1 text-right">
                  <span className="inline-flex items-center">
                    <Button size="sm" variant="ghost" aria-label={`One fewer ${e.name}`} onClick={() => update.mutate({ id: e.id, quantity: e.quantity - 1 })}>
                      −
                    </Button>
                    <span className="tnum w-8 text-center text-ink">{e.quantity}</span>
                    <Button size="sm" variant="ghost" aria-label={`One more ${e.name}`} onClick={() => update.mutate({ id: e.id, quantity: e.quantity + 1 })}>
                      +
                    </Button>
                  </span>
                </td>
                <td className="py-1 text-right">
                  <Button size="sm" variant="ghost" aria-label={`Remove ${e.name} entry`} title="Remove entry" onClick={() => remove.mutate(e.id)}>
                    ✕
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {entries.data && entries.data.rows.length < entries.data.total && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setLimit(limit + 200)}>
          Show more ({num(entries.data.total - entries.data.rows.length)} more)
        </Button>
      )}
    </div>
  );
}

function ConflictsTable() {
  const conflicts = useConflicts();
  if (conflicts.isLoading) return <Spinner />;
  if (!conflicts.data?.length)
    return (
      <div className="py-6 text-center text-sm text-ink-2">
        <Badge tone="good">No conflicts</Badge>
        <div className="mt-2">Every card you own covers all the active decks that use it.</div>
      </div>
    );
  return (
    <div>
      <p className="mb-3 text-xs text-ink-2">Cards you own, but not enough copies for every active deck that uses them (latest version of each deck; archived decks are ignored).</p>
      <table className="w-full text-sm" aria-label="Allocation conflicts">
        <thead className="text-xs text-ink-3">
          <tr className="border-b border-line">
            <th className="py-1.5 text-left font-normal">Card</th>
            <th className="py-1.5 text-right font-normal">Owned</th>
            <th className="py-1.5 text-right font-normal">Used by decks</th>
            <th className="py-1.5 pl-4 text-left font-normal">Decks</th>
            <th className="py-1.5 text-right font-normal">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {conflicts.data.map((c) => (
            <tr key={c.cardId}>
              <td className="py-1.5 text-ink">{c.name}</td>
              <td className="tnum py-1.5 text-right text-ink">{c.owned}</td>
              <td className="tnum py-1.5 text-right text-ink">{c.required}</td>
              <td className="py-1.5 pl-4 text-xs">
                {c.decks.map((d, i) => (
                  <span key={d.deckId}>
                    {i > 0 && ', '}
                    <button type="button" className="text-accent hover:underline" onClick={() => navigate({ name: 'deck', deckId: d.deckId })}>
                      {d.deckName}
                    </button>{' '}
                    <span className="text-ink-2">({d.quantity})</span>
                  </span>
                ))}
              </td>
              <td className="py-1.5 text-right">
                <Badge tone="warning">Short {c.required - c.owned}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CollectionPage() {
  const catalog = useCatalog();
  const summary = useCollectionSummary();
  const [tab, setTab] = useState<Tab>('owned');
  const [drawer, setDrawer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState({ text: '', location: '', condition: '' });
  const [report, setReport] = useState<CollectionImportResult | null>(null);
  const ready = catalog.data?.state === 'ready';

  const importFile = useMutation({
    mutationFn: () => api.collection.importFile(),
    onError: (e) => setError(errorMessage(e)),
    onSuccess: (r) => !r.cancelled && setReport(r),
  });
  const importText = useMutation({
    mutationFn: () => api.collection.importText({ text: paste.text, location: paste.location.trim() || undefined, condition: paste.condition.trim() || undefined }),
    onError: (e) => setError(errorMessage(e)),
    onSuccess: (r) => {
      setPasteOpen(false);
      setPaste({ ...paste, text: '' });
      setReport(r);
    },
  });
  const exportCsv = useMutation({
    mutationFn: () => api.collection.exportCsv(),
    onError: (e) => setError(errorMessage(e)),
    onSuccess: (r) => r.saved && setNotice(`Saved ${r.path}`),
  });
  const quickAdd = useMutation({
    mutationFn: (name: string) => api.collection.add({ name, quantity: 1 }),
    onError: (e) => setError(errorMessage(e)),
  });

  const s = summary.data;
  return (
    <>
      <PageHeader
        title="Collection"
        subtitle="The physical cards you own. Decks are checked against it; nothing here changes how Forge plays."
        actions={
          <>
            <Button disabled={!ready || importFile.isPending} onClick={() => importFile.mutate()}>
              Import file…
            </Button>
            <Button disabled={!ready} onClick={() => setPasteOpen(true)}>
              Paste list…
            </Button>
            <Button disabled={!s?.entries || exportCsv.isPending} onClick={() => exportCsv.mutate()}>
              Export CSV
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

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Cards" value={s ? num(s.totalCards) : '—'} detail={s ? `${num(s.entries)} entries` : undefined} />
        <Stat label="Distinct cards" value={s ? num(s.uniqueCards) : '—'} />
        <Stat label="Sets" value={s ? num(s.sets) : '—'} detail="with a recorded printing" />
        <Stat
          label="Conflicts"
          value={s ? num(s.conflicts) : '—'}
          detail={s ? (s.conflicts > 0 ? <Badge tone="warning">decks need more copies</Badge> : <Badge tone="good">none</Badge>) : undefined}
        />
      </div>

      {ready && s && s.entries === 0 && tab === 'owned' ? (
        <EmptyState
          title="Record your cards"
          action={
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => setPasteOpen(true)}>
                Paste a list
              </Button>
              <Button onClick={() => setTab('browse')}>Browse the catalog</Button>
            </div>
          }
        >
          Paste a list (“4 Counterspell”, “1 Sol Ring (LEA) 270”), import a CSV export from another collection tool, or add cards one by one from the catalog.
        </EmptyState>
      ) : (
        <Card>
          <div role="tablist" className="-mx-4 -mt-4 mb-4 flex border-b border-line px-2">
            {(
              [
                ['owned', 'My cards'],
                ['browse', 'Browse catalog'],
                ['conflicts', `Conflicts${s?.conflicts ? ` (${s.conflicts})` : ''}`],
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
          {tab === 'owned' && <OwnedTable onOpen={setDrawer} />}
          {tab === 'browse' && (
            <div className="flex h-[calc(100vh-24rem)] min-h-[420px] flex-col">
              <CardSearch
                onOpen={(r) => setDrawer(r.name)}
                action={(r) => (
                  <Button size="sm" aria-label={`Add one ${r.name} to collection`} title="Add one copy (printing not recorded). Open the card to choose a printing." onClick={() => quickAdd.mutate(r.name)}>
                    + 1
                  </Button>
                )}
              />
            </div>
          )}
          {tab === 'conflicts' && <ConflictsTable />}
        </Card>
      )}

      <CardDrawer name={drawer} onClose={() => setDrawer(null)} />

      <Modal
        open={pasteOpen}
        onOpenChange={setPasteOpen}
        title="Paste a card list"
        description="One card per line: “4 Counterspell”, “4x Counterspell”, “1 Sol Ring (LEA) 270” or “1 Sol Ring|LEA”. A CSV with a header row also works."
        wide
      >
        <div className="space-y-3">
          <textarea
            aria-label="Card list"
            className={`${inputClass} h-64 py-2 font-mono text-xs`}
            value={paste.text}
            onChange={(e) => setPaste({ ...paste, text: e.target.value })}
            spellCheck={false}
            placeholder={'4 Counterspell\n1 Sol Ring (LEA) 270\n22 Island'}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Location (optional)">
              <input className={inputClass} value={paste.location} onChange={(e) => setPaste({ ...paste, location: e.target.value })} placeholder="Binder, deck box…" />
            </Field>
            <Field label="Condition (optional)">
              <input className={inputClass} value={paste.condition} onChange={(e) => setPaste({ ...paste, condition: e.target.value })} placeholder="NM, LP…" />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPasteOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!paste.text.trim() || importText.isPending} onClick={() => importText.mutate()}>
              {importText.isPending ? 'Importing…' : 'Add to collection'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={!!report} onOpenChange={(o) => !o && setReport(null)} title="Import finished">
        {report && <ImportReport result={report} />}
        <div className="mt-4 flex justify-end">
          <Button variant="primary" onClick={() => setReport(null)}>
            Done
          </Button>
        </div>
      </Modal>
    </>
  );
}
