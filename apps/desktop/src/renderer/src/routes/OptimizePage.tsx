import { useQuery } from '@tanstack/react-query';
import { formatSubstitution, type OptimizationListRow, type Verdict } from '../../../shared/optimizer';
import { ExperimentStatusBadge } from '../components/status';
import { Badge, Button, Card, EmptyState, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { when } from '../lib/format';
import { keys } from '../lib/queries';
import { navigate } from '../lib/router';

export function VerdictBadge({ verdict }: { verdict: Verdict | null }) {
  if (verdict === 'improved') return <Badge tone="good" title="The 95% interval of the difference is above zero">Improvement confirmed</Badge>;
  if (verdict === 'worse') return <Badge tone="critical" title="The 95% interval of the difference is below zero">Worse than the baseline</Badge>;
  if (verdict === 'inconclusive') return <Badge tone="warning" title="The 95% interval of the difference includes zero">Not conclusive</Badge>;
  return null;
}

export function changesText(changes: OptimizationListRow['changes']): string {
  return changes.length === 0 ? '—' : changes.map(formatSubstitution).join(', ');
}

export function OptimizePage() {
  const list = useQuery({ queryKey: keys.optimizations, queryFn: () => api.optimizer.list() });
  return (
    <>
      <PageHeader
        title="Optimize"
        subtitle="Search for better versions of a deck within your collection; Forge plays every game."
        actions={
          <Button variant="primary" onClick={() => navigate({ name: 'new-optimization' })}>
            New optimization
          </Button>
        }
      />
      {list.isLoading && <Spinner label="Loading…" />}
      {list.data && list.data.length === 0 && (
        <EmptyState
          title="No optimizations yet"
          action={
            <Button variant="primary" onClick={() => navigate({ name: 'new-optimization' })}>
              New optimization
            </Button>
          }
        >
          Pick a deck, the opponents it should beat and the cards it may use. Mana Lab tries card substitutions, spends more games on
          the promising ones, and checks the best deck again on fresh games before recommending it.
        </EmptyState>
      )}
      {list.data && list.data.length > 0 && (
        <Card>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-ink-2">
              <tr>
                <th className="pb-2 font-medium">Name</th>
                <th className="pb-2 font-medium">Deck</th>
                <th className="pb-2 font-medium">Status</th>
                <th className="pb-2 font-medium">Changes</th>
                <th className="pb-2 font-medium">Validation</th>
                <th className="pb-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((o) => (
                <tr key={o.id} className="cursor-pointer border-t border-line hover:bg-surface-2" onClick={() => navigate({ name: 'optimization', optimizationId: o.id })}>
                  <td className="py-2 pr-3">
                    <button type="button" className="text-left font-medium text-ink hover:underline" onClick={() => navigate({ name: 'optimization', optimizationId: o.id })}>
                      {o.name}
                    </button>
                  </td>
                  <td className="py-2 pr-3 text-ink-2">
                    {o.deck.name} v{o.deck.versionNumber} · {o.opponents} opponent{o.opponents === 1 ? '' : 's'}
                  </td>
                  <td className="py-2 pr-3">
                    <div className="flex items-center gap-2">
                      <ExperimentStatusBadge status={o.status} />
                      {o.status === 'running' && <span className="text-xs text-ink-3">{o.phase}</span>}
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-ink-2">{changesText(o.changes)}</td>
                  <td className="py-2 pr-3">
                    <VerdictBadge verdict={o.verdict} />
                  </td>
                  <td className="py-2 text-ink-3">{when(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
