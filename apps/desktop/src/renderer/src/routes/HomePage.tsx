import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { ExperimentStatusBadge } from '../components/status';
import { Banner, Button, Card, EmptyState, PageHeader, Stat } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, num, pct, when } from '../lib/format';
import { useAppInfo, useDecks, useEngine, useExperiments } from '../lib/queries';
import { navigate } from '../lib/router';

export function HomePage() {
  const decks = useDecks();
  const experiments = useExperiments();
  const engine = useEngine();
  const info = useAppInfo();
  const [error, setError] = useState<string | null>(null);
  const importBundled = useMutation({
    mutationFn: () => api.decks.importBundled(),
    onError: (e) => setError(errorMessage(e)),
  });

  const deckCount = decks.data?.length ?? 0;
  const games = (experiments.data ?? []).reduce((n, e) => n + e.gamesRecorded, 0);
  const recent = (experiments.data ?? []).slice(0, 6);

  return (
    <>
      <PageHeader
        title="Home"
        subtitle="Simulate your decks with the Forge rules engine and see what actually wins."
        actions={
          <>
            <Button onClick={() => navigate({ name: 'decks' })}>Manage decks</Button>
            <Button variant="primary" disabled={deckCount === 0} onClick={() => navigate({ name: 'new-experiment' })}>
              New experiment
            </Button>
          </>
        }
      />
      {error && <Banner tone="critical" onClose={() => setError(null)}>{error}</Banner>}
      {engine.data?.state === 'error' && (
        <Banner tone="critical">
          The Forge engine could not start: {engine.data.message}
          {info.data && info.data.engine.missing.length > 0 && <div className="mt-1 text-ink-2">Missing: {info.data.engine.missing.join(', ')}</div>}
        </Banner>
      )}

      <StartupNotice />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Decks" value={num(deckCount)} detail={`${num((decks.data ?? []).reduce((n, d) => n + d.versionCount, 0))} versions`} />
        <Stat label="Experiments" value={num(experiments.data?.length ?? 0)} />
        <Stat label="Games simulated" value={num(games)} />
        <Stat
          label="Engine"
          value={engine.data?.state === 'ready' ? 'Ready' : engine.data?.state === 'starting' ? 'Starting…' : engine.data?.state === 'error' ? 'Unavailable' : 'Idle'}
          detail={info.data ? `Forge ${info.data.engine.forgeTag.replace('forge-', '')}` : undefined}
        />
      </div>

      {deckCount === 0 && !decks.isLoading ? (
        <EmptyState
          title="Start by importing decks"
          action={
            <div className="flex gap-2">
              <Button onClick={() => navigate({ name: 'decks' })}>Import deck files…</Button>
              {(info.data?.bundledDecks.length ?? 0) > 0 && (
                <Button variant="primary" disabled={importBundled.isPending} onClick={() => importBundled.mutate()}>
                  {importBundled.isPending ? 'Importing…' : 'Import the example decks'}
                </Button>
              )}
            </div>
          }
        >
          Import Forge .dck files or plain card lists. The examples include Blue Tempo and Dark Dreams plus two representative opponents.
        </EmptyState>
      ) : (
        <Card
          title="Recent experiments"
          actions={
            <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'lab' })}>
              All experiments
            </Button>
          }
        >
          {recent.length === 0 ? (
            <div className="text-sm text-ink-2">No experiments yet. Pick two decks and run a few hundred games.</div>
          ) : (
            <ul className="divide-y divide-line">
              {recent.map((e) => {
                const decisive = e.winsA + e.winsB;
                return (
                  <li key={e.id}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-surface-2"
                      onClick={() => navigate({ name: 'experiment', experimentId: e.id })}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-ink">{e.name}</div>
                        <div className="text-xs text-ink-2">
                          {num(e.gamesRecorded)} of {num(e.gamesRequested)} games · {when(e.createdAt)}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className="tnum text-sm text-ink-2">{decisive > 0 ? `${pct(e.winsA / decisive)} – ${pct(e.winsB / decisive)}` : '—'}</span>
                        <ExperimentStatusBadge status={e.status} />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

/** Crash recovery: what the previous session left interrupted, and whether it quit normally. */
function StartupNotice() {
  const info = useAppInfo();
  const [closed, setClosed] = useState(false);
  const s = info.data?.startup;
  if (!s || closed) return null;
  const { experiments, optimizations, games } = s.interrupted;
  const parts = [
    experiments ? `${experiments} experiment${experiments === 1 ? '' : 's'}` : null,
    optimizations ? `${optimizations} optimization${optimizations === 1 ? '' : 's'}` : null,
    games ? `${games} game${games === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  if (!s.uncleanShutdown && parts.length === 0) return null;
  return (
    <Banner tone={s.uncleanShutdown ? 'warning' : 'info'} onClose={() => setClosed(true)}>
      <span data-testid="startup-notice">
        {s.uncleanShutdown ? 'Mana Lab did not close normally last time. ' : ''}
        {parts.length > 0
          ? `${parts.join(', ')} ${parts.length === 1 && (experiments + optimizations + games === 1) ? 'was' : 'were'} interrupted; every finished game was kept. `
          : 'No work was lost. '}
        {experiments > 0 && (
          <button type="button" className="mr-2 text-accent hover:underline" onClick={() => navigate({ name: 'lab' })}>
            Resume experiments
          </button>
        )}
        {optimizations > 0 && (
          <button type="button" className="mr-2 text-accent hover:underline" onClick={() => navigate({ name: 'optimize' })}>
            Resume optimizations
          </button>
        )}
        {games > 0 && <span className="text-ink-2">Interrupted games are listed under Play; they never count as losses.</span>}
      </span>
    </Banner>
  );
}
