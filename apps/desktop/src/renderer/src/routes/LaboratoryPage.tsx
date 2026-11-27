import { ExperimentStatusBadge } from '../components/status';
import { TemplatesCard } from '../components/TemplateDialog';
import { Badge, Button, EmptyState, PageHeader, ProgressBar } from '../components/ui';
import { useProgress } from '../lib/events';
import { num, pct, when } from '../lib/format';
import { useDecks, useExperiments } from '../lib/queries';
import { navigate } from '../lib/router';

export function LaboratoryPage() {
  const experiments = useExperiments();
  const decks = useDecks();
  const live = useProgress((s) => s.byId);

  return (
    <>
      <PageHeader
        title="Laboratory"
        subtitle="Thousands of Forge AI-versus-AI games between exact deck versions: head to head, round robins and variant comparisons."
        actions={
          <Button variant="primary" disabled={(decks.data?.length ?? 0) === 0} onClick={() => navigate({ name: 'new-experiment' })}>
            New experiment
          </Button>
        }
      />
      {(decks.data?.length ?? 0) > 0 && <TemplatesCard />}
      {experiments.data && experiments.data.length === 0 ? (
        <EmptyState
          title="No experiments yet"
          action={
            <Button variant="primary" disabled={(decks.data?.length ?? 0) === 0} onClick={() => navigate({ name: 'new-experiment' })}>
              New experiment
            </Button>
          }
        >
          {(decks.data?.length ?? 0) === 0 ? 'Import at least one deck first.' : 'Pick two decks, choose how many games, and let Forge play them.'}
        </EmptyState>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-surface-2 text-left text-xs text-ink-2">
              <tr>
                <th className="px-4 py-2 font-medium">Experiment</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="w-48 px-4 py-2 font-medium">Games</th>
                <th className="px-4 py-2 text-right font-medium">Deck A</th>
                <th className="px-4 py-2 text-right font-medium">Deck B</th>
                <th className="px-4 py-2 font-medium">Excluded</th>
                <th className="px-4 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(experiments.data ?? []).map((e) => {
                const p = live[e.id];
                const recorded = p && e.status === 'running' ? p.recordedGames : e.gamesRecorded;
                const winsA = p && e.status === 'running' ? p.winsA : e.winsA;
                const winsB = p && e.status === 'running' ? p.winsB : e.winsB;
                const decisive = winsA + winsB;
                const excluded = recorded - decisive;
                const failures = (e.outcomes.timeout ?? 0) + (e.outcomes.error ?? 0);
                return (
                  <tr key={e.id} className="cursor-pointer hover:bg-surface-2" onClick={() => navigate({ name: 'experiment', experimentId: e.id })}>
                    <td className="px-4 py-2.5 font-medium text-ink">{e.name}</td>
                    <td className="px-4 py-2.5">
                      <ExperimentStatusBadge status={e.status} />
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="tnum mb-1 text-xs text-ink-2">
                        {num(recorded)} / {num(e.gamesRequested)}
                      </div>
                      <ProgressBar value={recorded} max={e.gamesRequested} label={`${e.name} progress`} />
                    </td>
                    <td className="tnum px-4 py-2.5 text-right text-ink">{decisive ? pct(winsA / decisive) : '—'}</td>
                    <td className="tnum px-4 py-2.5 text-right text-ink">{decisive ? pct(winsB / decisive) : '—'}</td>
                    <td className="px-4 py-2.5">
                      {excluded > 0 ? (
                        <Badge tone={failures > 0 ? 'warning' : 'neutral'} title="Draws, turn limits, timeouts and engine errors are reported separately and never counted as losses">
                          {num(excluded)}
                        </Badge>
                      ) : (
                        <span className="text-ink-3">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-ink-2">{when(e.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
