import Plotly from 'plotly.js-basic-dist-min';
import { useEffect, useRef } from 'react';

export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Shared chart chrome: recessive grid, hairline axis, system sans, text in ink tokens (never series color). */
export function baseLayout(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const ink2 = cssVar('--ink-2');
  return {
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    font: { family: cssVar('--font-sans') || 'system-ui, sans-serif', size: 12, color: ink2 },
    margin: { l: 48, r: 12, t: 8, b: 40 },
    hoverlabel: { bgcolor: cssVar('--surface-3'), bordercolor: cssVar('--border-strong'), font: { color: cssVar('--ink'), size: 12 } },
    xaxis: { showgrid: false, zeroline: false, linecolor: cssVar('--axis'), tickcolor: cssVar('--axis'), ticks: 'outside', fixedrange: true },
    yaxis: { gridcolor: cssVar('--grid'), zeroline: false, linecolor: 'rgba(0,0,0,0)', fixedrange: true, rangemode: 'tozero' },
    legend: { orientation: 'h', x: 0, y: 1.12, font: { color: ink2 }, traceorder: 'normal' },
    bargap: 0.18,
    barcornerradius: 4,
    ...extra,
  };
}

export function Chart({ data, layout, height = 260, label }: { data: unknown[]; layout: Record<string, unknown>; height?: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    void Plotly.react(el, data, layout, { displayModeBar: false, responsive: true });
  }, [data, layout]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => Plotly.Plots.resize(el));
    ro.observe(el);
    return () => {
      ro.disconnect();
      Plotly.purge(el);
    };
  }, []);
  return <div ref={ref} role="img" aria-label={label} style={{ height }} />;
}
