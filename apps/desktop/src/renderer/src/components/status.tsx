import type { ExperimentRow, SimulationOutcome } from '../../../shared/api';
import { Badge } from './ui';

export function ExperimentStatusBadge({ status }: { status: ExperimentRow['status'] }) {
  switch (status) {
    case 'running':
      return <Badge tone="info">Running</Badge>;
    case 'completed':
      return <Badge tone="good">Completed</Badge>;
    case 'cancelled':
      return <Badge tone="neutral">Cancelled</Badge>;
    case 'interrupted':
      return <Badge tone="warning">Interrupted</Badge>;
    case 'failed':
      return <Badge tone="critical">Failed</Badge>;
    default:
      return <Badge tone="neutral">Pending</Badge>;
  }
}

export const OUTCOME_LABEL: Record<SimulationOutcome, string> = {
  win: 'Win',
  draw: 'Draw',
  turn_limit: 'Turn limit',
  timeout: 'Timeout',
  error: 'Engine error',
  cancelled: 'Cancelled',
};

/** Timeouts and engine errors are failures, not results; they use status tones with icons. */
export function OutcomeBadge({ outcome }: { outcome: SimulationOutcome }) {
  const tone = outcome === 'timeout' ? 'warning' : outcome === 'error' ? 'critical' : outcome === 'win' ? 'good' : 'neutral';
  return <Badge tone={tone}>{OUTCOME_LABEL[outcome]}</Badge>;
}

export function DeckSwatch({ seat }: { seat: 0 | 1 }) {
  return <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: seat === 0 ? 'var(--deck-a)' : 'var(--deck-b)' }} />;
}
