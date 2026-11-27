import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { CARD_ROLES, ROLE_LABELS } from '@mana-lab/card-data';
import { api } from '../lib/api';
import { errorMessage } from '../lib/format';
import { keys, queryClient, useCard } from '../lib/queries';
import { navigate } from '../lib/router';
import { CardImage } from './CardImage';
import { ManaCost } from './ManaCost';
import { Badge, Banner, Button, cx, Field, inputClass, Spinner } from './ui';

/** Side panel with everything about one card: rules text, printings, copies owned, decks, roles. */
export function CardDrawer({ name, onClose }: { name: string | null; onClose: () => void }) {
  const card = useCard(name);
  const [printing, setPrinting] = useState<string>('');
  const [qty, setQty] = useState(1);
  const [location, setLocation] = useState('');
  const [condition, setCondition] = useState('');
  const [error, setError] = useState<string | null>(null);
  const entries = useQuery({
    queryKey: keys.collection({ cardName: name }),
    queryFn: () => api.collection.entries({ cardName: name! }),
    enabled: !!name,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.card(name ?? '') });
    void entries.refetch();
  };
  const add = useMutation({
    mutationFn: () => {
      const p = card.data?.printings.find((x) => x.id === printing);
      return api.collection.add({
        name: name!,
        setCode: p && p.setCode !== '*' ? p.setCode : undefined,
        collectorNumber: p && p.setCode !== '*' ? p.collectorNumber || undefined : undefined,
        quantity: qty,
        location: location.trim() || null,
        condition: condition.trim() || null,
      });
    },
    onSuccess: refresh,
    onError: (e) => setError(errorMessage(e)),
  });
  const update = useMutation({
    mutationFn: (v: { id: string; quantity: number }) => api.collection.update(v),
    onSuccess: refresh,
    onError: (e) => setError(errorMessage(e)),
  });
  const setRole = useMutation({
    mutationFn: (v: { role: (typeof CARD_ROLES)[number]; present: boolean | null }) => api.cards.setRole({ name: name!, ...v }),
    onSuccess: (d) => queryClient.setQueryData(keys.card(name ?? ''), d),
  });

  const d = card.data;
  const firstPrinting = d?.printings.find((p) => p.setCode !== '*');
  return (
    <Dialog.Root open={!!name} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed right-0 top-0 z-50 flex h-full w-[min(760px,96vw)] flex-col overflow-y-auto border-l border-line-strong bg-surface p-5 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold text-ink">{name}</Dialog.Title>
            <Dialog.Close asChild>
              <Button size="sm" variant="ghost" aria-label="Close">
                Close
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Card details, printings and collection</Dialog.Description>
          {error && (
            <div className="mt-3">
              <Banner tone="critical" onClose={() => setError(null)}>
                {error}
              </Banner>
            </div>
          )}
          {card.isLoading && <Spinner label="Loading…" />}
          {card.data === null && <div className="mt-4 text-sm text-ink-2">This card is not in the catalog.</div>}
          {d && (
            <div className="mt-4 grid gap-5 md:grid-cols-[220px_1fr]">
              <div>
                <CardImage name={d.name} setCode={firstPrinting?.setCode} collectorNumber={firstPrinting?.collectorNumber} />
                <div className="mt-2 text-[11px] text-ink-3">Image: Scryfall (cached). Rules: Forge.</div>
              </div>
              <div className="min-w-0 space-y-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ManaCost cost={d.manaCost} />
                    <span className="text-sm text-ink-2">{d.typeLine}</span>
                    {d.power !== null && (
                      <span className="text-sm text-ink-2">
                        {d.power}/{d.toughness}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 whitespace-pre-line text-sm text-ink">{d.oracleText}</p>
                  {d.faces.length > 1 &&
                    d.faces.slice(1).map((f) => (
                      <div key={f.name} className="mt-2 rounded-md border border-line p-2 text-sm">
                        <div className="font-medium text-ink">
                          {f.name} <ManaCost cost={f.manaCost} />
                        </div>
                        <div className="text-xs text-ink-2">{f.typeLine}</div>
                        <p className="mt-1 whitespace-pre-line text-ink">{f.oracleText}</p>
                      </div>
                    ))}
                </div>

                <div>
                  <div className="mb-1 text-xs font-semibold text-ink-2">Roles</div>
                  <div className="flex flex-wrap gap-1.5">
                    {CARD_ROLES.map((role) => {
                      const on = d.roles.includes(role);
                      const override = d.roleSources.overrides.find((o) => o.role === role);
                      return (
                        <button
                          key={role}
                          type="button"
                          aria-pressed={on}
                          title={override ? 'Set by you (click to change; right-click to reset)' : 'Click to set'}
                          onClick={() => setRole.mutate({ role, present: !on })}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setRole.mutate({ role, present: null });
                          }}
                          className={cx(
                            'rounded-full border px-2 py-0.5 text-xs',
                            on ? 'border-accent bg-accent/15 text-ink' : 'border-line text-ink-3 hover:text-ink-2',
                            override && 'underline decoration-dotted',
                          )}
                        >
                          {ROLE_LABELS[role]}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-3">From Forge's card script and curated tags; your changes are underlined.</div>
                </div>

                <div>
                  <div className="mb-1 flex items-baseline justify-between text-xs font-semibold text-ink-2">
                    <span>Your copies</span>
                    <span className="font-normal">
                      {d.owned} owned · {d.required} used by your decks
                      {d.required > d.owned && d.owned > 0 && (
                        <span className="ml-2">
                          <Badge tone="warning">Shortfall {d.required - d.owned}</Badge>
                        </span>
                      )}
                    </span>
                  </div>
                  {(entries.data?.rows ?? []).length > 0 && (
                    <table className="mb-3 w-full text-sm">
                      <tbody className="divide-y divide-line">
                        {entries.data!.rows.map((e) => (
                          <tr key={e.id}>
                            <td className="py-1 text-ink-2">{e.setCode === '*' ? 'Printing not recorded' : `${e.setName ?? e.setCode} #${e.collectorNumber}`}</td>
                            <td className="py-1 text-ink-3">{[e.condition, e.location].filter(Boolean).join(' · ')}</td>
                            <td className="py-1 text-right">
                              <span className="inline-flex items-center gap-1">
                                <Button size="sm" variant="ghost" aria-label="One fewer" onClick={() => update.mutate({ id: e.id, quantity: e.quantity - 1 })}>
                                  −
                                </Button>
                                <span className="tnum w-6 text-center text-ink">{e.quantity}</span>
                                <Button size="sm" variant="ghost" aria-label="One more" onClick={() => update.mutate({ id: e.id, quantity: e.quantity + 1 })}>
                                  +
                                </Button>
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <div className="grid grid-cols-2 gap-2 rounded-md border border-line p-3 md:grid-cols-4">
                    <div className="col-span-2">
                      <Field label="Printing">
                        <select aria-label="Printing to add" className={`${inputClass} h-8 text-xs`} value={printing} onChange={(e) => setPrinting(e.target.value)}>
                          <option value="">Printing not recorded</option>
                          {d.printings
                            .filter((p) => p.setCode !== '*')
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.setName ?? p.setCode} ({p.releaseDate?.slice(0, 4) ?? '?'}) #{p.collectorNumber} · {p.rarity ?? ''}
                                {p.owned ? ` · ${p.owned} owned` : ''}
                              </option>
                            ))}
                        </select>
                      </Field>
                    </div>
                    <Field label="Quantity">
                      <input type="number" min={1} max={999} className={`${inputClass} h-8`} value={qty} onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))} />
                    </Field>
                    <Field label="Condition">
                      <input className={`${inputClass} h-8`} value={condition} onChange={(e) => setCondition(e.target.value)} placeholder="NM, LP…" />
                    </Field>
                    <div className="col-span-2">
                      <Field label="Location">
                        <input className={`${inputClass} h-8`} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Binder, box…" />
                      </Field>
                    </div>
                    <div className="col-span-2 flex items-end">
                      <Button variant="primary" className="w-full whitespace-nowrap" disabled={add.isPending} onClick={() => add.mutate()}>
                        Add to collection
                      </Button>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-xs font-semibold text-ink-2">In your decks</div>
                  {d.decks.length === 0 ? (
                    <div className="text-sm text-ink-3">Not in any active deck.</div>
                  ) : (
                    <ul className="text-sm">
                      {d.decks.map((x) => (
                        <li key={x.deckId}>
                          <button type="button" className="text-accent hover:underline" onClick={() => navigate({ name: 'deck', deckId: x.deckId })}>
                            {x.deckName}
                          </button>{' '}
                          <span className="text-ink-2">
                            {x.quantity}× (v{x.versionNumber})
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <div className="mb-1 text-xs font-semibold text-ink-2">Printings ({d.printings.filter((p) => p.setCode !== '*').length})</div>
                  <div className="max-h-56 overflow-y-auto rounded-md border border-line">
                    <table className="w-full text-xs">
                      <tbody className="divide-y divide-line">
                        {d.printings
                          .filter((p) => p.setCode !== '*')
                          .map((p) => (
                            <tr key={p.id}>
                              <td className="px-2 py-1 text-ink">{p.setName ?? p.setCode}</td>
                              <td className="px-2 py-1 text-ink-3">{p.releaseDate?.slice(0, 4)}</td>
                              <td className="px-2 py-1 text-ink-3">#{p.collectorNumber}</td>
                              <td className="px-2 py-1 text-ink-3">{p.rarity}</td>
                              <td className="px-2 py-1 text-right text-ink-2">{p.owned ? `${p.owned} owned` : ''}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
