import type { Interval } from '@mana-lab/analytics';

export const isNum = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

export function pct(x: number | null | undefined, digits = 1): string {
  return isNum(x) ? `${(x * 100).toFixed(digits)}%` : '—';
}

export function ci(i: Interval | null | undefined, digits = 1): string {
  if (!i || !isNum(i.low) || !isNum(i.high)) return 'no decisive games yet';
  return `${(i.low * 100).toFixed(digits)}–${(i.high * 100).toFixed(digits)}%`;
}

export function num(x: number | null | undefined, digits = 0): string {
  return isNum(x) ? x.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits }) : '—';
}

export function duration(seconds: number | null | undefined): string {
  if (!isNum(seconds)) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)} h ago`;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function errorMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  // Electron prefixes IPC errors with the channel name.
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
