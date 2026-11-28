import type { CardInstanceView, DecisionOption } from '@mana-lab/domain';
import { ManaCost } from '../ManaCost';
import { cx } from '../ui';

export interface CardInteraction {
  option?: DecisionOption | undefined;
  chosen?: boolean;
  onAct?: (() => void) | undefined;
  onInspect?: (() => void) | undefined;
  /** May be dragged onto the battlefield, which sends the same option as a click. */
  draggable?: boolean;
}

/** Drag payload type: the dragged card's instance id. */
export const CARD_DRAG_TYPE = 'application/x-mana-lab-card';

/**
 * A card on the table, drawn from what Forge reported for this perspective. Hidden cards show
 * only a back. Clickable when the open decision offers it; otherwise clicking inspects it.
 */
export function GameCard({ card, size = 'md', option, chosen, onAct, onInspect, attackingLabel, draggable }: { card: CardInstanceView; size?: 'sm' | 'md' | 'lg'; attackingLabel?: string } & CardInteraction) {
  const dims = size === 'sm' ? 'h-[64px] w-[46px]' : size === 'lg' ? 'h-[112px] w-[86px]' : 'h-[100px] w-[80px]';
  if (!card.visible) {
    return (
      <div
        className={cx(dims, 'shrink-0 rounded-md border border-line-strong bg-[repeating-linear-gradient(45deg,var(--surface-3),var(--surface-3)_6px,var(--surface-2)_6px,var(--surface-2)_12px)]')}
        role="img"
        aria-label="Hidden card"
        title="Hidden card"
      />
    );
  }
  const counters = Object.entries(card.counters ?? {}).filter(([, n]) => n > 0);
  const actionable = !!option && !option.disabled;
  const isCreature = /\bCreature\b/.test(card.typeLine ?? '');
  return (
    <button
      type="button"
      data-card-id={card.instanceId}
      data-actionable={actionable ? 'true' : undefined}
      aria-label={`${card.name ?? 'Card'}${card.tapped ? ', tapped' : ''}${actionable ? `. ${option.label}` : ''}`}
      title={actionable ? option.label : (card.typeLine ?? undefined)}
      onClick={() => (actionable ? onAct?.() : onInspect?.())}
      draggable={actionable && draggable ? true : undefined}
      onDragStart={
        actionable && draggable
          ? (e) => {
              e.dataTransfer.setData(CARD_DRAG_TYPE, card.instanceId);
              e.dataTransfer.effectAllowed = 'move';
            }
          : undefined
      }
      onMouseEnter={onInspect}
      onFocus={onInspect}
      className={cx(
        dims,
        'relative flex shrink-0 flex-col overflow-hidden rounded-md border bg-surface-2 p-1 text-left transition-transform',
        size === 'sm' ? 'text-[9px]' : 'text-[10px]',
        // Tapped: turned, labelled "↷ tapped"; not dimmed, so its text stays readable.
        card.tapped && 'rotate-[10deg]',
        actionable ? 'cursor-pointer border-accent ring-2 ring-accent' : 'border-line-strong',
        chosen && 'bg-accent/20 ring-2 ring-ink',
        card.attacking && 'translate-y-[-6px]',
      )}
    >
      <div className="flex items-start justify-between gap-0.5">
        <span className="line-clamp-2 font-semibold leading-tight text-ink">{card.name}</span>
      </div>
      {card.manaCost && (
        <div className="mt-0.5 scale-90 origin-left">
          <ManaCost cost={card.manaCost} />
        </div>
      )}
      <div className="mt-auto line-clamp-2 leading-tight text-ink-3">{card.tapped ? <span className="text-ink-2">↷ tapped</span> : card.typeLine}</div>
      <div className="mt-0.5 flex flex-wrap items-center gap-0.5">
        {counters.map(([k, n]) => (
          <span key={k} className="rounded bg-surface-3 px-0.5 text-[9px] text-ink" title={`${n} ${k} counter(s)`}>
            {k.replace('P1P1', '+1/+1').replace('M1M1', '-1/-1')}×{n}
          </span>
        ))}
        {card.summoningSick && isCreature && (
          <span className="text-[9px] text-ink-3" title="Summoning sick">
            sick
          </span>
        )}
      </div>
      {(card.power !== undefined || card.toughness !== undefined) && isCreature && (
        <div className="absolute bottom-0.5 right-0.5 rounded bg-surface px-1 font-semibold text-ink">
          {card.power}/{card.toughness}
          {(card.markedDamage ?? 0) > 0 && <span className="ml-0.5 text-critical" title={`${card.markedDamage} damage marked`}>−{card.markedDamage}</span>}
        </div>
      )}
      {(card.attacking || (card.blocking?.length ?? 0) > 0) && (
        <span className="absolute left-0 right-0 top-[38%] bg-ink/85 py-0.5 text-center text-[9px] font-semibold text-surface">
          {card.attacking ? (attackingLabel ?? 'Attacking') : 'Blocking'}
        </span>
      )}
      {chosen && <span className="absolute left-0.5 top-0.5 rounded-full bg-ink px-1 text-[9px] text-surface">✓</span>}
    </button>
  );
}
