import { analyzeDeck, checkDeckRules, DEFAULT_DECK_RULES } from '@mana-lab/analytics';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { DeckCardRow } from '../../../shared/api';
import { CardDrawer } from '../components/CardDrawer';
import { DeckAnalysisPanel } from '../components/DeckAnalysis';
import { Badge, Banner, Button, Card, Field, inputClass, inputCls, Modal, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { deckInfo, GROUP_ORDER, groupOf, linesFromVersion } from '../lib/deck';
import { errorMessage, when } from '../lib/format';
import { keys, useDeck, useLookup, useSettings, useVersion } from '../lib/queries';
import { navigate } from '../lib/router';
import { AvailabilityTable, RuleProblems } from './DeckEditorPage';
import { ValidationBadge } from './DecksPage';

function CardGroups({ cards, onOpen }: { cards: DeckCardRow[]; onOpen: (name: string) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, DeckCardRow[]>();
    for (const c of cards) m.set(groupOf(c.typeLine, c.zone), [...(m.get(groupOf(c.typeLine, c.zone)) ?? []), c]);
    return [...m.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
  }, [cards]);
  return (
    <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
      {groups.map(([name, list]) => (
        <div key={name}>
          <div className="mb-1.5 flex items-baseline justify-between border-b border-line pb-1 text-xs font-semibold text-ink-2">
            <span>{name}</span>
            <span className="tnum">{list.reduce((n, c) => n + c.quantity, 0)}</span>
          </div>
          <ul className="space-y-0.5">
            {list.map((c) => (
              <li key={`${c.zone}-${c.name}-${c.setCode}`} className="flex items-baseline gap-2 text-sm" title={c.typeLine ?? undefined}>
                <span className="tnum w-5 text-right text-ink-2">{c.quantity}</span>
                <button type="button" className="min-w-0 flex-1 truncate text-left text-ink hover:underline" onClick={() => onOpen(c.name)}>
                  {c.name}
                </button>
                <span className="font-mono text-xs text-ink-3">{c.manaCost?.replace(/[{}]/g, '').replace(/\s/g, '') || ''}</span>
                <span className="w-10 text-right text-[11px] text-ink-3">{c.setCode ?? ''}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function DeckDetailPage({ deckId, versionId }: { deckId: string; versionId?: string }) {
  const deck = useDeck(deckId);
  const selectedId = versionId ?? deck.data?.versions[0]?.id;
  const version = useVersion(selectedId);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [text, setText] = useState('');
  const [notes, setNotes] = useState('');
  const [meta, setMeta] = useState({ name: '', description: '', archetype: '' });
  const [dupName, setDupName] = useState('');
  const [drawer, setDrawer] = useState<string | null>(null);
  const settings = useSettings();
  const lookup = useLookup((version.data?.cards ?? []).map((c) => c.name));
  const info = useMemo(() => deckInfo(linesFromVersion(version.data?.cards ?? []), lookup.data), [version.data, lookup.data]);
  const analysis = useMemo(() => analyzeDeck(info), [info]);
  const problems = useMemo(() => checkDeckRules(info, settings.data?.deckRules ?? DEFAULT_DECK_RULES), [info, settings.data]);
  // Forge's own hint (AI:RemoveDeck:All), from the catalog.
  const aiLimited = useMemo(
    () => [...new Set(info.filter((c) => lookup.data?.[c.name]?.aiPlayable === false).map((c) => c.name))].sort(),
    [info, lookup.data],
  );
  const availability = useQuery({
    queryKey: keys.availability(selectedId ?? ''),
    queryFn: () => api.collection.deckAvailability({ versionId: selectedId! }),
    enabled: !!selectedId,
  });

  useEffect(() => {
    if (deck.data) setMeta({ name: deck.data.deck.name, description: deck.data.deck.description ?? '', archetype: deck.data.deck.archetype ?? '' });
  }, [deck.data]);

  const fail = (e: unknown) => setError(errorMessage(e));
  const validate = useMutation({ mutationFn: () => api.decks.validate({ versionId: selectedId! }), onError: fail, onSuccess: () => void version.refetch() });
  const exportDck = useMutation({
    mutationFn: () => api.decks.exportDck({ versionId: selectedId! }),
    onError: fail,
    onSuccess: (r) => r.saved && setNotice(`Saved ${r.path}`),
  });
  const saveVersion = useMutation({
    mutationFn: () => api.decks.saveVersion({ deckId, text, notes: notes.trim() || undefined }),
    onError: fail,
    onSuccess: (r) => {
      setEditOpen(false);
      setNotice(r.created ? `Saved as version ${r.version.versionNumber}.` : 'No changes: the list matches the latest version.');
      navigate({ name: 'deck', deckId, versionId: r.version.id });
    },
  });
  const saveMeta = useMutation({
    mutationFn: () => api.decks.updateMeta({ deckId, name: meta.name.trim(), description: meta.description.trim() || null, archetype: meta.archetype.trim() || null }),
    onError: fail,
    onSuccess: () => {
      setMetaOpen(false);
      void deck.refetch();
    },
  });
  const duplicate = useMutation({
    mutationFn: () => api.decks.duplicate({ versionId: selectedId!, name: dupName.trim() }),
    onError: fail,
    onSuccess: (r) => {
      setDupOpen(false);
      navigate({ name: 'deck', deckId: r.deck.id });
    },
  });

  if (deck.isLoading) return <Spinner label="Loading deck…" />;
  if (!deck.data) return <Banner tone="critical">Deck not found.</Banner>;
  const d = deck.data.deck;
  const v = version.data?.version;
  const cards = version.data?.cards ?? [];
  const versionIndex = deck.data.versions.findIndex((x) => x.id === selectedId);
  const previous = versionIndex >= 0 ? deck.data.versions[versionIndex + 1] : undefined;

  return (
    <>
      <PageHeader
        title={d.name}
        subtitle={
          <span>
            {d.archetype ? `${d.archetype} · ` : ''}
            {deck.data.versions.length} version{deck.data.versions.length === 1 ? '' : 's'}
            {d.source ? ` · from ${d.source}` : ''}
          </span>
        }
        actions={
          <>
            <Button variant="ghost" onClick={() => setMetaOpen(true)}>
              Edit details
            </Button>
            <Button disabled={!v} onClick={() => exportDck.mutate()}>
              Export .dck
            </Button>
            <Button
              disabled={!v}
              onClick={() => {
                setDupName(`${d.name} (copy)`);
                setDupOpen(true);
              }}
            >
              Duplicate
            </Button>
            <Button
              variant="ghost"
              disabled={!v}
              onClick={() => {
                setText(v?.dckText ?? '');
                setNotes('');
                setEditOpen(true);
              }}
            >
              Edit as text
            </Button>
            <Button disabled={!v} onClick={() => navigate({ name: 'deck-compare', versionA: previous?.id ?? v!.id, versionB: v!.id })}>
              Compare…
            </Button>
            <Button disabled={!v} onClick={() => navigate({ name: 'deck-edit', deckId, versionId: v!.id })}>
              Open in editor
            </Button>
            <Button disabled={!v} onClick={() => navigate({ name: 'new-optimization', deckId, ...(v ? { versionId: v.id } : {}) })}>
              Optimize…
            </Button>
            <Button variant="primary" disabled={!v} onClick={() => navigate({ name: 'new-experiment', deckAId: deckId, deckVersionAId: v?.id })}>
              Simulate…
            </Button>
          </>
        }
      />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="good" onClose={() => setNotice(null)}>{notice}</Banner>}
      {d.description && <p className="-mt-2 mb-5 max-w-3xl text-sm text-ink-2">{d.description}</p>}

      <div className="grid gap-5 lg:grid-cols-[1fr_280px]">
        <div className="space-y-5">
          <Card title={v ? `Version ${v.versionNumber}` : 'Cards'} actions={v && <ValidationBadge valid={v.validation?.valid ?? null} />}>
            {version.isLoading ? <Spinner /> : <CardGroups cards={cards} onOpen={setDrawer} />}
            {cards.some((c) => !c.typeLine) && (
              <div className="mt-4 text-xs text-ink-3">Card types and costs appear once the Forge engine has described these cards.</div>
            )}
          </Card>
          {v && (
            <Card title="Analysis">
              <DeckAnalysisPanel analysis={analysis} />
            </Card>
          )}
          {v && (
            <Card title="Collection">
              {availability.data ? <AvailabilityTable lines={availability.data} lookup={lookup.data} /> : <Spinner />}
            </Card>
          )}
          {v?.validation && !v.validation.valid && (
            <Card title="Forge validation">
              <ul className="list-inside list-disc text-sm text-ink">
                {v.validation.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        <aside className="space-y-5">
          <Card
            title="Forge"
            actions={
              <Button size="sm" variant="ghost" disabled={!v || validate.isPending} onClick={() => validate.mutate()}>
                {validate.isPending ? 'Checking…' : 'Validate'}
              </Button>
            }
          >
            {v?.validation ? (
              <div className="space-y-1 text-xs text-ink-2">
                <div>{v.validation.valid ? 'Forge accepts this deck for Constructed play.' : 'Forge reported problems.'}</div>
                <div>Engine {v.validatedEngineCommit?.slice(0, 10)}</div>
              </div>
            ) : (
              <div className="text-xs text-ink-2">Not checked by Forge yet.</div>
            )}
          </Card>
          <Card title="House rules">
            <RuleProblems problems={problems} />
          </Card>
          {aiLimited.length > 0 && (
            <Card title="Forge AI">
              <div className="text-sm text-ink" data-testid="ai-limited">
                <Badge tone="warning">AI-limited cards</Badge>
                <p className="mt-2 text-xs text-ink-2">
                  Forge marks {aiLimited.join(', ')} as cards its AI cannot play well. In simulations Forge's AI plays this deck, so these cards are likely undervalued
                  there; see docs/ai-benchmarks.md.
                </p>
              </div>
            </Card>
          )}
          <Card title="History">
            <ol className="space-y-1">
              {deck.data.versions.map((x) => (
                <li key={x.id}>
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'deck', deckId, versionId: x.id })}
                    className={`w-full rounded-md px-2 py-1.5 text-left text-sm ${x.id === selectedId ? 'bg-surface-3 text-ink' : 'text-ink-2 hover:bg-surface-2'}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium">v{x.versionNumber}</span>
                      <span className="text-xs text-ink-3">{when(x.createdAt)}</span>
                    </div>
                    {x.notes && <div className="truncate text-xs text-ink-3">{x.notes}</div>}
                    {(deck.data.usedByExperiments[x.id] ?? 0) > 0 && (
                      <div className="mt-0.5">
                        <Badge tone="info">{deck.data.usedByExperiments[x.id]} experiment(s)</Badge>
                      </div>
                    )}
                  </button>
                </li>
              ))}
            </ol>
          </Card>
        </aside>
      </div>

      <CardDrawer name={drawer} onClose={() => setDrawer(null)} />

      <Modal open={editOpen} onOpenChange={setEditOpen} title="Edit deck list" description="Saving creates a new version; existing versions and their results never change." wide>
        <div className="space-y-3">
          <textarea className={inputCls('h-80 py-2 font-mono text-xs')} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          <Field label="What changed?">
            <input className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. 23 Islands, cut Twiddle" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!text.trim() || saveVersion.isPending} onClick={() => saveVersion.mutate()}>
              {saveVersion.isPending ? 'Saving…' : 'Save new version'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={metaOpen} onOpenChange={setMetaOpen} title="Deck details">
        <div className="space-y-3">
          <Field label="Name">
            <input className={inputClass} value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} />
          </Field>
          <Field label="Archetype">
            <input className={inputClass} value={meta.archetype} onChange={(e) => setMeta({ ...meta, archetype: e.target.value })} placeholder="e.g. Tempo / disruption" />
          </Field>
          <Field label="Description">
            <textarea className={inputCls('h-24 py-2')} value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setMetaOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!meta.name.trim() || saveMeta.isPending} onClick={() => saveMeta.mutate()}>
              Save
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={dupOpen} onOpenChange={setDupOpen} title="Duplicate deck" description="Creates a new deck starting from this version (useful for branches such as variants).">
        <div className="space-y-3">
          <Field label="New deck name">
            <input className={inputClass} value={dupName} onChange={(e) => setDupName(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDupOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!dupName.trim() || duplicate.isPending} onClick={() => duplicate.mutate()}>
              Duplicate
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
