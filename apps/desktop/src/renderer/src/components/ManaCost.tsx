/** Mana cost as compact symbols, e.g. {2}{U}{U} -> 2 U U. Text, not color, carries the meaning. */
export function ManaCost({ cost }: { cost: string | null | undefined }) {
  if (!cost) return null;
  const symbols = cost.match(/\{([^}]+)\}/g)?.map((t) => t.slice(1, -1)) ?? cost.split(/\s+/);
  return (
    <span className="inline-flex items-center gap-0.5 font-mono text-[11px] text-ink-2" aria-label={`Mana cost ${symbols.join(' ')}`}>
      {symbols.map((sym, i) => (
        <span key={i} className="inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-line-strong bg-surface-2 px-0.5 leading-none">
          {sym}
        </span>
      ))}
    </span>
  );
}
