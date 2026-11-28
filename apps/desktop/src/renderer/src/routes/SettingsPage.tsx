import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { AppSettings } from '../../../shared/api';
import { Banner, Button, Card, Field, inputClass, inputCls, Modal, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, num } from '../lib/format';
import { keys, queryClient, useAppInfo, useCatalog, useEngine, useSettings } from '../lib/queries';

/** Sets of the 1993–94 "Old School" community format (Forge set codes). */
const OLD_SCHOOL_SETS = ['LEA', 'LEB', '2ED', 'ARN', 'ATQ', 'LEG', 'DRK', 'FEM'];
const lines = (v: string) => v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

export function SettingsPage() {
  const settings = useSettings();
  const info = useAppInfo();
  const engine = useEngine();
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [message, setMessage] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  useEffect(() => {
    if (settings.data) setDraft(settings.data);
  }, [settings.data]);
  const save = useMutation({
    mutationFn: (s: AppSettings) => api.settings.update(s),
    onSuccess: (s) => {
      queryClient.setQueryData(keys.settings, s);
      setMessage({ tone: 'good', text: 'Settings saved. Simulation settings apply to experiments started from now on.' });
    },
    onError: (e) => setMessage({ tone: 'critical', text: errorMessage(e) }),
  });
  const restart = useMutation({ mutationFn: () => api.engine.start() });
  const clearImages = useMutation({
    mutationFn: () => api.images.clear(),
    onSuccess: () => setMessage({ tone: 'good', text: 'Image cache cleared.' }),
    onError: (e) => setMessage({ tone: 'critical', text: errorMessage(e) }),
  });
  const backup = useMutation({
    mutationFn: () => api.data.backup(),
    onSuccess: (r) => r.saved && setMessage({ tone: 'good', text: `Backup saved to ${r.path} (${num((r.sizeBytes ?? 0) / 1e6, 1)} MB).` }),
    onError: (e) => setMessage({ tone: 'critical', text: errorMessage(e) }),
  });
  const restore = useMutation({ mutationFn: () => api.data.restore(), onError: (e) => setMessage({ tone: 'critical', text: errorMessage(e) }) });
  const [showNotices, setShowNotices] = useState(false);
  const [prefetchProgress, setPrefetchProgress] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => api.onEvent((e) => e.type === 'images.prefetch' && setPrefetchProgress({ done: e.done, total: e.total })), []);
  const prefetch = useMutation({
    mutationFn: () => api.images.prefetch(),
    onSuccess: (r) => {
      setPrefetchProgress(null);
      setMessage({
        tone: r.failed > 0 ? 'critical' : 'good',
        text: `Images for offline use: ${num(r.downloaded)} downloaded, ${num(r.cached)} already cached${r.failed ? `, ${num(r.failed)} unavailable` : ''} (of ${num(r.total)} printings).`,
      });
    },
    onError: (e) => {
      setPrefetchProgress(null);
      setMessage({ tone: 'critical', text: errorMessage(e) });
    },
  });
  const catalog = useCatalog();
  const rebuild = useMutation({ mutationFn: () => api.catalog.rebuild(), onError: (e) => setMessage({ tone: 'critical', text: errorMessage(e) }) });
  if (!draft) return null;
  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setDraft({ ...draft, [k]: v });
  const int = (v: string, fallback: number) => (Number.isFinite(Number.parseInt(v, 10)) ? Number.parseInt(v, 10) : fallback);
  const caps = engine.data?.capabilities;
  const rules = draft.deckRules;
  const setRules = (patch: Partial<AppSettings['deckRules']>) => set('deckRules', { ...rules, ...patch });

  return (
    <>
      <PageHeader title="Settings" subtitle="Resource limits and engine configuration. Everything runs on this computer." />
      {message && <Banner tone={message.tone} onClose={() => setMessage(null)}>{message.text}</Banner>}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Simulation">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Default parallel workers" hint={`${info.data?.cpuCount ?? '?'} CPU threads. Forge's AI is multi-threaded; half the threads is a good start.`}>
              <input type="number" min={1} max={32} className={inputClass} value={draft.workers} onChange={(e) => set('workers', int(e.target.value, draft.workers))} />
            </Field>
            <Field label="Memory per worker (MB)" hint="Java heap per Forge process. Peak use measured at about 850 MB.">
              <input type="number" min={512} max={16384} step={256} className={inputClass} value={draft.heapMbPerWorker} onChange={(e) => set('heapMbPerWorker', int(e.target.value, draft.heapMbPerWorker))} />
            </Field>
            <Field label="Games per batch" hint="Games sent to a worker at a time (25–100 recommended).">
              <input type="number" min={1} max={1000} className={inputClass} value={draft.batchSize} onChange={(e) => set('batchSize', int(e.target.value, draft.batchSize))} />
            </Field>
            <Field label="Default games per experiment">
              <input type="number" min={1} max={100000} className={inputClass} value={draft.defaultGames} onChange={(e) => set('defaultGames', int(e.target.value, draft.defaultGames))} />
            </Field>
            <Field label="Default time limit per game (seconds)">
              <input type="number" min={5} max={3600} className={inputClass} value={Math.round(draft.gameTimeoutMs / 1000)} onChange={(e) => set('gameTimeoutMs', int(e.target.value, 120) * 1000)} />
            </Field>
            <Field label="Default turn limit" hint="Blank for none.">
              <input className={inputClass} value={draft.maxTurns ?? ''} onChange={(e) => set('maxTurns', e.target.value.trim() ? int(e.target.value, 80) : null)} inputMode="numeric" />
            </Field>
          </div>
        </Card>
        <Card title="Engine">
          <div className="space-y-4">
            <Field
              label="Java executable"
              hint={
                info.data?.java.bundled
                  ? 'Using the Java runtime bundled with Mana Lab. Enter a path only to use a different Java 17+.'
                  : '“java” uses the bundled runtime when the app has one, otherwise JAVA_HOME or the Java on your PATH (17 or newer).'
              }
            >
              <input className={inputClass} value={draft.javaPath} onChange={(e) => set('javaPath', e.target.value)} spellCheck={false} />
            </Field>
            <dl className="space-y-1.5 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-ink-3">Status</dt>
                <dd className="text-ink">{engine.data?.state ?? '—'}{engine.data?.message ? ` — ${engine.data.message}` : ''}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-ink-3">Forge</dt>
                <dd className="font-mono text-ink">{info.data?.engine.forgeTag} · {info.data?.engine.forgeCommit.slice(0, 12)}</dd>
              </div>
              {caps && (
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-3">Bridge / Java</dt>
                  <dd className="font-mono text-ink">{caps.bridgeVersion} · protocol {caps.protocolVersion} · Java {caps.javaVersion}</dd>
                </div>
              )}
              {info.data && (
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-3">Java runtime</dt>
                  <dd className="truncate font-mono text-ink" title={info.data.java.path}>
                    {info.data.java.bundled ? 'bundled' : info.data.java.path}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-ink-3">AI profiles</dt>
                <dd className="text-ink">{caps?.aiProfiles.join(', ') ?? '—'}</dd>
              </div>
              {info.data && info.data.engine.missing.length > 0 && (
                <div className="text-critical">Missing engine files: {info.data.engine.missing.join(', ')}</div>
              )}
            </dl>
            <Button size="sm" disabled={restart.isPending} onClick={() => restart.mutate()}>
              Start engine
            </Button>
          </div>
        </Card>
        <Card
          title="House rules"
          actions={
            <>
              <Button size="sm" variant="ghost" onClick={() => setRules({ minMainDeck: 60, maxMainDeck: null, maxSideboard: 15, maxCopies: 4, banned: [], restricted: [], allowedSets: null })}>
                Standard 60
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRules({ allowedSets: OLD_SCHOOL_SETS })} title={OLD_SCHOOL_SETS.join(' ')}>
                Old School sets
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <p className="text-xs text-ink-2">
              Checked in the deck editor on top of Forge's own Constructed validation. Basic lands and cards that allow any number of copies are exempt from the copy limit (from Forge's card data).
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Minimum main deck">
                <input type="number" min={1} max={500} className={inputClass} value={rules.minMainDeck} onChange={(e) => setRules({ minMainDeck: int(e.target.value, rules.minMainDeck) })} />
              </Field>
              <Field label="Maximum main deck" hint="Blank for no limit.">
                <input className={inputClass} inputMode="numeric" value={rules.maxMainDeck ?? ''} onChange={(e) => setRules({ maxMainDeck: e.target.value.trim() ? int(e.target.value, 60) : null })} />
              </Field>
              <Field label="Copies of a card">
                <input type="number" min={1} max={100} className={inputClass} value={rules.maxCopies} onChange={(e) => setRules({ maxCopies: int(e.target.value, rules.maxCopies) })} />
              </Field>
              <Field label="Maximum sideboard" hint="Blank for no limit.">
                <input className={inputClass} inputMode="numeric" value={rules.maxSideboard ?? ''} onChange={(e) => setRules({ maxSideboard: e.target.value.trim() ? int(e.target.value, 15) : null })} />
              </Field>
              <Field label="Banned cards" hint="One per line.">
                <textarea className={inputCls('h-24 py-2 text-xs')} value={rules.banned.join('\n')} onChange={(e) => setRules({ banned: lines(e.target.value) })} />
              </Field>
              <Field label="Restricted cards (one copy)" hint="One per line.">
                <textarea className={inputCls('h-24 py-2 text-xs')} value={rules.restricted.join('\n')} onChange={(e) => setRules({ restricted: lines(e.target.value) })} />
              </Field>
            </div>
            <Field label="Allowed sets" hint="Forge set codes separated by spaces; blank allows every set.">
              <input
                className={inputClass}
                value={rules.allowedSets?.join(' ') ?? ''}
                onChange={(e) => {
                  const sets = e.target.value.toUpperCase().split(/[\s,]+/).filter(Boolean);
                  setRules({ allowedSets: sets.length ? sets : null });
                }}
                spellCheck={false}
              />
            </Field>
          </div>
        </Card>
        <Card title="Cards and images">
          <div className="space-y-4">
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" className="mt-1" checked={draft.downloadImages} onChange={(e) => set('downloadImages', e.target.checked)} />
              <span>
                Download card images from Scryfall when first shown
                <span className="block text-xs text-ink-2">The only network access Mana Lab makes. Images are kept on this computer; with downloads off, cached images still show.</span>
              </span>
            </label>
            <Field label="Image cache size (MB)">
              <input type="number" min={50} max={20000} step={50} className={inputClass} value={draft.imageCacheMb} onChange={(e) => set('imageCacheMb', int(e.target.value, draft.imageCacheMb))} />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={prefetch.isPending || !draft.downloadImages} onClick={() => prefetch.mutate()}>
                {prefetch.isPending ? `Downloading… ${prefetchProgress ? `${num(prefetchProgress.done)} / ${num(prefetchProgress.total)}` : ''}` : 'Download images for my decks and collection'}
              </Button>
              <Button size="sm" disabled={clearImages.isPending} onClick={() => clearImages.mutate()}>
                Clear image cache
              </Button>
            </div>
            <dl className="space-y-1.5 border-t border-line pt-3 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-ink-3">Card catalog</dt>
                <dd className="text-ink">
                  {catalog.data?.state === 'ready'
                    ? `${num(catalog.data.catalog.cards)} cards · ${num(catalog.data.catalog.printings)} printings · ${num(catalog.data.catalog.sets)} sets`
                    : (catalog.data?.state ?? '—')}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-ink-3">Built from Forge</dt>
                <dd className="font-mono text-ink">{catalog.data?.catalog.engineCommit?.slice(0, 12) ?? '—'}</dd>
              </div>
            </dl>
            <Button size="sm" variant="ghost" disabled={rebuild.isPending || catalog.data?.state === 'building'} onClick={() => rebuild.mutate()}>
              Rebuild catalog from Forge
            </Button>
          </div>
        </Card>
        <Card title="Data">
          <dl className="space-y-1.5 text-xs">
            <div>
              <dt className="text-ink-3">Data directory</dt>
              <dd className="break-all font-mono text-ink">{info.data?.dataDir}</dd>
            </div>
            <div>
              <dt className="text-ink-3">Database</dt>
              <dd className="break-all font-mono text-ink">{info.data?.databasePath}</dd>
            </div>
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" disabled={backup.isPending} onClick={() => backup.mutate()}>
              {backup.isPending ? 'Backing up…' : 'Back up database…'}
            </Button>
            <Button size="sm" variant="danger" disabled={restore.isPending} onClick={() => restore.mutate()}>
              Restore from backup…
            </Button>
          </div>
          <p className="mt-2 text-xs text-ink-3">
            A backup is one file with every deck version, your collection, experiments, games and optimizations; it is safe to make while experiments run. Restoring
            checks the file, keeps the current database as before-restore-…sqlite and restarts Mana Lab.
          </p>
        </Card>
        <Card title="About">
          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-3"><dt className="text-ink-3">Mana Lab</dt><dd className="text-ink">{info.data?.appVersion}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-3">Electron / Node</dt><dd className="text-ink">{info.data?.versions.electron} / {info.data?.versions.node}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-3">Platform</dt><dd className="text-ink">{info.data?.platform}</dd></div>
          </dl>
          <p className="mt-1.5 text-xs text-ink-3">GPL-3.0-or-later. Rules by Forge (GPL-3.0). Magic: The Gathering is © Wizards of the Coast.</p>
          <Button size="sm" className="mt-2" onClick={() => setShowNotices(true)}>
            Licenses and notices…
          </Button>
          <NoticesDialog open={showNotices} onOpenChange={setShowNotices} />
        </Card>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => settings.data && setDraft(settings.data)}>Revert</Button>
        <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate(draft)}>Save settings</Button>
      </div>
      <p className="mt-2 text-right text-xs text-ink-3">Memory for {draft.workers} worker(s): about {num((draft.workers * (draft.heapMbPerWorker + 300)) / 1024, 1)} GB.</p>
    </>
  );
}

/** Licenses of everything the build contains (spec 19.4). */
function NoticesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const notices = useQuery({ queryKey: ['notices'], queryFn: () => api.app.notices(), enabled: open, staleTime: Infinity });
  const exportNotices = useMutation({ mutationFn: () => api.app.exportNotices() });
  const n = notices.data;
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Licenses and notices" description="What this build contains and under which licenses." wide>
      {!n ? (
        <div className="text-sm text-ink-2">Loading…</div>
      ) : (
        <div className="space-y-4 text-sm text-ink" data-testid="notices">
          <section>
            <h3 className="font-semibold">Mana Lab</h3>
            <p className="text-ink-2">Free software under {n.manaLab.license}; the complete corresponding source is published with each release.</p>
          </section>
          <section>
            <h3 className="font-semibold">Forge rules engine</h3>
            <p className="text-ink-2">
              {n.forge.tag} ({n.forge.commit.slice(0, 12)}), {n.forge.license}, unmodified. Source: <span className="break-all font-mono text-xs">{n.forge.source}</span>
            </p>
          </section>
          <section>
            <h3 className="font-semibold">Card names and images</h3>
            <p className="text-ink-2">
              Magic: The Gathering, its card names and artwork are property of Wizards of the Coast. Card images are not distributed with Mana Lab; they are downloaded from
              Scryfall on request and cached on this computer under Scryfall's terms. Mana Lab is not affiliated with Wizards of the Coast or Scryfall.
            </p>
          </section>
          <section>
            <h3 className="font-semibold">Java runtime</h3>
            <p className="text-ink-2">
              {n.javaRuntime.bundled
                ? `OpenJDK (GPL-2.0 with the Classpath Exception), linked with only the modules the engine needs: ${n.javaRuntime.modules.join(', ')}. Each module's notices are in ${n.javaRuntime.legalDir}.`
                : 'This build runs on the Java installed on this computer; it bundles no runtime.'}
            </p>
          </section>
          <section>
            <h3 className="font-semibold">Java libraries in the engine</h3>
            {n.java ? (
              <ul tabIndex={0} aria-label="Java libraries" className="mt-1 max-h-48 overflow-y-auto text-xs text-ink-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                {n.java.map((d) => (
                  <li key={`${d.group}:${d.artifact}`}>
                    {d.group}:{d.artifact} {d.version} — {d.licenses.length ? d.licenses.join('; ') : 'license not stated in its POM'}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-ink-3">Listed in packaged builds (written by pnpm engine:stage).</p>
            )}
          </section>
          <section>
            <h3 className="font-semibold">JavaScript packages ({n.npm.length})</h3>
            <ul tabIndex={0} aria-label="JavaScript packages" className="mt-1 max-h-48 overflow-y-auto text-xs text-ink-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              {n.npm.map((p) => (
                <li key={`${p.name}@${p.version}`}>
                  {p.name} {p.version} — {p.license}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-ink-3">Electron and Chromium licenses are in LICENSE.electron.txt and LICENSES.chromium.html next to the application.</p>
          </section>
          <Button size="sm" disabled={exportNotices.isPending} onClick={() => exportNotices.mutate()}>
            Save full notices as text…
          </Button>
        </div>
      )}
    </Modal>
  );
}
