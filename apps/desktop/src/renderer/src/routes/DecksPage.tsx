import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { ImportResult } from '../../../shared/api';
import { Badge, Banner, Button, EmptyState, Field, inputClass, inputCls, Modal, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, num, when } from '../lib/format';
import { useAppInfo, useDecks } from '../lib/queries';
import { navigate } from '../lib/router';

export function ValidationBadge({ valid }: { valid: boolean | null }) {
  if (valid === null) return <Badge tone="neutral" title="Forge has not checked this version yet">Not validated</Badge>;
  return valid ? (
    <Badge tone="good" title="Forge accepts this deck">Forge-valid</Badge>
  ) : (
    <Badge tone="warning" title="Forge reported problems with this deck">Problems</Badge>
  );
}

export function ImportReport({ result, onClose }: { result: ImportResult; onClose: () => void }) {
  if (result.cancelled) return null;
  const invalid = result.imported.filter((i) => i.validation && !i.validation.valid);
  return (
    <Banner tone={result.errors.length > 0 || invalid.length > 0 ? 'warning' : 'good'} onClose={onClose}>
      {result.imported.length > 0 && (
        <div>
          Imported {result.imported.map((i) => i.deck.name).join(', ')}.
          {result.imported.some((i) => i.validation === null) && ' Forge validation is pending (the engine was not available).'}
        </div>
      )}
      {invalid.map((i) => (
        <div key={i.version.id}>
          {i.deck.name}: {i.validation?.problems.join('; ')}
        </div>
      ))}
      {result.errors.map((e) => (
        <div key={e.source}>
          Could not import {e.source}: {e.message}
        </div>
      ))}
    </Banner>
  );
}

export function DecksPage() {
  const decks = useDecks();
  const info = useAppInfo();
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteName, setPasteName] = useState('');
  const [pasteText, setPasteText] = useState('');

  const onDone = (r: ImportResult) => {
    setResult(r);
    setError(null);
  };
  const importFiles = useMutation({ mutationFn: () => api.decks.importFiles(), onSuccess: onDone, onError: (e) => setError(errorMessage(e)) });
  const importBundled = useMutation({ mutationFn: () => api.decks.importBundled(), onSuccess: onDone, onError: (e) => setError(errorMessage(e)) });
  const importText = useMutation({
    mutationFn: () => api.decks.importText({ text: pasteText, name: pasteName.trim() || undefined }),
    onSuccess: (r) => {
      onDone(r);
      if (r.imported.length > 0) {
        setPasteOpen(false);
        setPasteText('');
        setPasteName('');
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const busy = importFiles.isPending || importBundled.isPending || importText.isPending;

  return (
    <>
      <PageHeader
        title="Decks"
        subtitle="Every edit creates a new immutable version; games and experiments always reference an exact version."
        actions={
          <>
            {(info.data?.bundledDecks.length ?? 0) > 0 && (
              <Button variant="ghost" disabled={busy} onClick={() => importBundled.mutate()}>
                Import example decks
              </Button>
            )}
            <Button disabled={busy} onClick={() => setPasteOpen(true)}>
              Paste a list…
            </Button>
            <Button disabled={busy} onClick={() => navigate({ name: 'deck-edit' })}>
              New deck
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => importFiles.mutate()}>
              {busy ? 'Importing…' : 'Import files…'}
            </Button>
          </>
        }
      />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {result && <ImportReport result={result} onClose={() => setResult(null)} />}

      {decks.data && decks.data.length === 0 ? (
        <EmptyState title="No decks yet">Import Forge .dck files, plain text lists ("4 Lightning Bolt"), paste a list, or build one with New deck.</EmptyState>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-surface-2 text-left text-xs text-ink-2">
              <tr>
                <th className="px-4 py-2 font-medium">Deck</th>
                <th className="px-4 py-2 font-medium">Archetype</th>
                <th className="px-4 py-2 text-right font-medium">Cards</th>
                <th className="px-4 py-2 text-right font-medium">Versions</th>
                <th className="px-4 py-2 font-medium">Forge</th>
                <th className="px-4 py-2 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(decks.data ?? []).map((d) => (
                <tr key={d.id} className="cursor-pointer hover:bg-surface-2" onClick={() => navigate({ name: 'deck', deckId: d.id })}>
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-ink">{d.name}</div>
                    {d.description && <div className="max-w-md truncate text-xs text-ink-3">{d.description}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-ink-2">{d.archetype ?? '—'}</td>
                  <td className="tnum px-4 py-2.5 text-right text-ink-2">
                    {d.latestVersion.mainCount}
                    {d.latestVersion.sideboardCount > 0 && ` + ${d.latestVersion.sideboardCount}`}
                  </td>
                  <td className="tnum px-4 py-2.5 text-right text-ink-2">v{d.latestVersion.versionNumber}</td>
                  <td className="px-4 py-2.5">
                    <ValidationBadge valid={d.latestVersion.valid} />
                  </td>
                  <td className="px-4 py-2.5 text-ink-2">{when(d.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {decks.data && <div className="border-t border-line px-4 py-2 text-xs text-ink-3">{num(decks.data.length)} decks</div>}
        </div>
      )}

      <Modal open={pasteOpen} onOpenChange={setPasteOpen} title="Paste a deck list" description="Forge .dck text or one card per line, e.g. “4 Counterspell”. A line “Sideboard” starts the sideboard." wide>
        <div className="space-y-3">
          <Field label="Deck name">
            <input className={inputClass} value={pasteName} onChange={(e) => setPasteName(e.target.value)} placeholder="Taken from the list when it has one" />
          </Field>
          <Field label="Cards">
            <textarea
              className={inputCls('h-72 py-2 font-mono text-xs')}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={'4 Prodigal Sorcerer\n4 Psychic Venom\n22 Island\n\nSideboard\n2 Flood'}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPasteOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!pasteText.trim() || importText.isPending} onClick={() => importText.mutate()}>
              {importText.isPending ? 'Importing…' : 'Import'}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
