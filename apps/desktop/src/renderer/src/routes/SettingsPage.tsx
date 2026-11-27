import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { AppSettings } from '../../../shared/api';
import { Banner, Button, Card, Field, inputClass, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, num } from '../lib/format';
import { keys, queryClient, useAppInfo, useEngine, useSettings } from '../lib/queries';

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
      setMessage({ tone: 'good', text: 'Settings saved. They apply to experiments started from now on.' });
    },
    onError: (e) => setMessage({ tone: 'critical', text: errorMessage(e) }),
  });
  const restart = useMutation({ mutationFn: () => api.engine.start() });
  if (!draft) return null;
  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setDraft({ ...draft, [k]: v });
  const int = (v: string, fallback: number) => (Number.isFinite(Number.parseInt(v, 10)) ? Number.parseInt(v, 10) : fallback);
  const caps = engine.data?.capabilities;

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
            <Field label="Java executable" hint="Java 17 or newer. A bundled runtime is planned for installers.">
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
        </Card>
        <Card title="About">
          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-3"><dt className="text-ink-3">Mana Lab</dt><dd className="text-ink">{info.data?.appVersion}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-3">Electron / Node</dt><dd className="text-ink">{info.data?.versions.electron} / {info.data?.versions.node}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-3">Platform</dt><dd className="text-ink">{info.data?.platform}</dd></div>
            <div className="text-ink-3">GPL-3.0-or-later. Rules by Forge (GPL-3.0). Magic: The Gathering is © Wizards of the Coast.</div>
          </dl>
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
