import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { parseDck } from '@mana-lab/domain';
import { applyTemplate, describeTemplateChanges, EXPERIMENT_TEMPLATES, mainCount, resolvedEdits, type ExperimentTemplate } from '../../../shared/templates';
import { api } from '../lib/api';
import { errorMessage, num } from '../lib/format';
import { keys, useDecks } from '../lib/queries';
import { navigate } from '../lib/router';
import { Banner, Button, Card, Field, inputClass, Modal } from './ui';

const GAMES = [100, 500, 1000];

function TemplateForm({ t, onDone }: { t: ExperimentTemplate; onDone: () => void }) {
  const decks = useDecks();
  const byName = (n: string) => decks.data?.find((d) => d.name.toLowerCase() === n.toLowerCase());
  const base = t.kind === 'round_robin' ? undefined : byName(t.deck);
  const version = useQuery({
    queryKey: keys.version(base?.latestVersion.id ?? ''),
    queryFn: () => api.decks.version({ versionId: base!.latestVersion.id }),
    enabled: !!base && t.kind === 'variant',
  });
  const list = useMemo(() => (version.data ? parseDck(version.data.version.dckText) : null), [version.data]);
  const [fill, setFill] = useState(t.kind === 'variant' ? t.fillDefault : '');
  const [games, setGames] = useState(500);
  const [opponents, setOpponents] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const others = (decks.data ?? []).filter((d) => base && d.id !== base.id && !d.name.startsWith(`${base.name} —`));
  useEffect(() => setOpponents(others.map((d) => d.latestVersion.id)), [decks.data, base?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useMutation({
    mutationFn: () => api.experiments.fromTemplate({ templateId: t.id, ...(t.kind === 'variant' ? { fillCard: fill } : {}), opponentVersionIds: opponents, games }),
    onSuccess: (e) => {
      onDone();
      navigate({ name: 'experiment', experimentId: e.id });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (t.kind === 'optimize') {
    return (
      <div className="space-y-3 text-sm text-ink-2">
        <p>Searches for one-card changes to {t.deck} using only cards you own and your other decks don't need, then checks the best result on fresh games.</p>
        <Button
          variant="primary"
          disabled={!base}
          onClick={() => {
            onDone();
            navigate({ name: 'new-optimization', ...(base ? { deckId: base.id, versionId: base.latestVersion.id } : {}) });
          }}
        >
          Set up the optimization
        </Button>
        {!base && <p className="text-xs text-warning">! Import the example decks first.</p>}
      </div>
    );
  }

  const missing = t.kind === 'round_robin' ? t.decks.filter((n) => !byName(n)) : base ? [] : [t.deck];
  let preview: string | null = null;
  let previewError: string | null = null;
  const fillOptions: Array<{ name: string; count: number }> = [];
  if (t.kind === 'variant' && list) {
    const edits = resolvedEdits(list, t);
    const delta = -edits.reduce((n, e) => n + e.delta, 0);
    const names = [...new Set(list.main.map((e) => e.name))].filter((n) => !edits.some((e) => e.card.toLowerCase() === n.toLowerCase()));
    for (const n of names) if (delta >= 0 || mainCount(list, n) >= -delta) fillOptions.push({ name: n, count: mainCount(list, n) });
    try {
      preview = describeTemplateChanges(applyTemplate(list, t, fill).changes);
    } catch (e) {
      previewError = errorMessage(e);
    }
  }

  return (
    <div className="space-y-4">
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {missing.length > 0 && <Banner tone="warning">Import the example decks first ({missing.join(', ')} missing).</Banner>}
      {t.kind === 'variant' && base && (
        <>
          <div className="text-sm text-ink">
            {base.name} v{base.latestVersion.versionNumber} against “{base.name} — {t.variantName}”: <span className="font-medium">{preview ?? '…'}</span>
          </div>
          {previewError && <div className="text-sm text-critical">✕ {previewError}</div>}
          <Field label="Copies to keep the deck size go to / come from" hint="Your choice; the default is only a suggestion. Forge validates the variant before the games start.">
            <select aria-label="Balancing card" className={inputClass} value={fill} onChange={(e) => setFill(e.target.value)}>
              {fillOptions.map((o) => (
                <option key={o.name} value={o.name}>
                  {o.name} ({o.count} in the deck)
                </option>
              ))}
            </select>
          </Field>
          <fieldset>
            <legend className="mb-1 text-xs font-medium text-ink-2">Opponents (both versions play each)</legend>
            {others.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={opponents.includes(d.latestVersion.id)}
                  onChange={() => setOpponents(opponents.includes(d.latestVersion.id) ? opponents.filter((x) => x !== d.latestVersion.id) : [...opponents, d.latestVersion.id])}
                />
                {d.name}
              </label>
            ))}
          </fieldset>
        </>
      )}
      {t.kind === 'round_robin' && <div className="text-sm text-ink-2">Every pair among {t.decks.join(', ')} ({num((t.decks.length * (t.decks.length - 1)) / 2)} matchups).</div>}
      <div>
        <div className="mb-1 text-xs font-medium text-ink-2">Games per matchup</div>
        <div className="flex gap-2">
          {GAMES.map((g) => (
            <Button key={g} size="sm" variant={games === g ? 'primary' : 'secondary'} onClick={() => setGames(g)}>
              {num(g)}
            </Button>
          ))}
        </div>
      </div>
      <Button
        variant="primary"
        disabled={missing.length > 0 || run.isPending || !!previewError || (t.kind === 'variant' && opponents.length === 0)}
        onClick={() => run.mutate()}
      >
        {run.isPending ? 'Validating and starting…' : 'Run experiment'}
      </Button>
    </div>
  );
}

/** The bundled experiment templates (spec 16.1). */
export function TemplatesCard() {
  const [open, setOpen] = useState<ExperimentTemplate | null>(null);
  return (
    <Card title="Experiment templates" className="mb-5">
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        {EXPERIMENT_TEMPLATES.map((t) => (
          <li key={t.id}>
            <button type="button" className="h-full w-full rounded-md border border-line px-3 py-2 text-left hover:bg-surface-2" onClick={() => setOpen(t)}>
              <div className="text-sm font-medium text-ink">{t.title}</div>
              <div className="text-xs text-ink-2">{t.question}</div>
            </button>
          </li>
        ))}
      </ul>
      <Modal open={!!open} onOpenChange={(o) => !o && setOpen(null)} title={open?.title ?? ''} description={open?.question}>
        {open && <TemplateForm key={open.id} t={open} onDone={() => setOpen(null)} />}
      </Modal>
    </Card>
  );
}
