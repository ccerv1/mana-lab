import type { CardInstanceView, DecisionOption, PlayerView } from '@mana-lab/domain';
import type { OfferedOptions } from '../../lib/play';
import { cx } from '../ui';
import { GameCard } from './GameCard';

export interface BoardHandlers {
  offered: OfferedOptions;
  act: (option: DecisionOption) => void;
  inspect: (card: CardInstanceView) => void;
  /**
   * During a priority decision a hand card Forge offers may also be dragged onto the battlefield;
   * the drop sends the same option as clicking it (Forge then asks whatever it needs).
   */
  dragToPlay?: boolean;
}

const isLand = (c: CardInstanceView) => /\bLand\b/.test(c.typeLine ?? '');
const isCreature = (c: CardInstanceView) => /\bCreature\b/.test(c.typeLine ?? '');

/** A permanent with the Auras/Equipment attached to it listed underneath as labelled chips. */
function PermanentStack({ card, attached, h, attackingLabel }: { card: CardInstanceView; attached: CardInstanceView[]; h: BoardHandlers; attackingLabel?: string | undefined }) {
  const option = h.offered.byCard.get(card.instanceId);
  return (
    <div className="flex flex-col items-start gap-0.5">
      <GameCard
        card={card}
        option={option}
        chosen={h.offered.chosen.has(card.instanceId)}
        onAct={option ? () => h.act(option) : undefined}
        onInspect={() => h.inspect(card)}
        {...(attackingLabel ? { attackingLabel } : {})}
      />
      {attached.map((a) => {
        const o = h.offered.byCard.get(a.instanceId);
        const actionable = !!o && !o.disabled;
        return (
          <button
            key={a.instanceId}
            type="button"
            data-card-id={a.instanceId}
            title={actionable ? o.label : `${a.name ?? 'Card'} (attached)`}
            aria-label={`${a.name ?? 'Card'}, attached to ${card.name ?? 'card'}${actionable ? `. ${o.label}` : ''}`}
            onMouseEnter={() => h.inspect(a)}
            onFocus={() => h.inspect(a)}
            onClick={() => (actionable ? h.act(o) : h.inspect(a))}
            className={cx(
              'w-[80px] truncate rounded border bg-surface-2 px-1 py-0.5 text-left text-[10px] text-ink',
              actionable ? 'border-accent ring-1 ring-accent' : 'border-line-strong',
            )}
          >
            ⤷ {a.visible ? a.name : 'Hidden card'}
          </button>
        );
      })}
    </div>
  );
}

function Row({ cards, all, h, empty, label, attackLabels }: { cards: CardInstanceView[]; all: CardInstanceView[]; h: BoardHandlers; empty: string; label: string; attackLabels: Map<string, string> }) {
  return (
    <div className={cx('flex flex-wrap items-start gap-2 py-1', cards.length ? 'min-h-[104px]' : 'min-h-8')} aria-label={label}>
      {cards.length === 0 && <span className="self-center text-xs text-ink-3">{empty}</span>}
      {cards.map((c) => (
        <PermanentStack key={c.instanceId} card={c} attached={all.filter((a) => a.attachedTo === c.instanceId)} h={h} attackingLabel={attackLabels.get(c.instanceId)} />
      ))}
    </div>
  );
}

export function PlayerSummary({
  player,
  label,
  active,
  priority,
  option,
  onAct,
  onOpenZone,
  testId,
}: {
  player: PlayerView;
  label: string;
  active: boolean;
  priority: boolean;
  option?: DecisionOption | undefined;
  onAct?: (() => void) | undefined;
  onOpenZone: (zone: 'graveyard' | 'exile') => void;
  testId: string;
}) {
  const pool = Object.entries(player.manaPool).filter(([, n]) => n > 0);
  const targetable = !!option && !option.disabled;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" data-testid={testId}>
      <button
        type="button"
        disabled={!targetable}
        onClick={onAct}
        title={targetable ? option.label : undefined}
        aria-label={`${player.name}, ${player.life} life${targetable ? `. ${option.label}` : ''}`}
        className={cx('flex items-baseline gap-2 rounded-md px-2 py-1', targetable ? 'cursor-pointer ring-2 ring-accent' : 'cursor-default')}
      >
        <span className="text-[11px] uppercase tracking-wide text-ink-3">{label}</span>
        <span className="text-sm font-semibold text-ink">{player.name}</span>
        <span className="tnum text-2xl font-semibold text-ink" data-testid={`${testId}-life`}>
          {player.life}
        </span>
        <span className="text-ink-3">life</span>
        {player.poison > 0 && <span className="text-ink-2">· {player.poison} poison</span>}
      </button>
      {active && <span className="rounded-full border border-line-strong px-2 py-0.5 text-[11px] text-ink-2">Active player</span>}
      {priority && <span className="rounded-full border border-accent/60 px-2 py-0.5 text-[11px] text-accent">Has priority</span>}
      <span className="text-ink-2">Hand {player.handSize}</span>
      <span className="text-ink-2">Library {player.librarySize}</span>
      <button type="button" className="text-ink-2 underline-offset-2 hover:underline" onClick={() => onOpenZone('graveyard')}>
        Graveyard {player.graveyard.length}
      </button>
      <button type="button" className="text-ink-2 underline-offset-2 hover:underline" onClick={() => onOpenZone('exile')}>
        Exile {player.exile.length}
      </button>
      {pool.length > 0 && (
        <span className="text-ink-2" title="Floating mana">
          Mana pool: {pool.map(([c, n]) => `${n}${c}`).join(' ')}
        </span>
      )}
    </div>
  );
}

/** One side of the table: creatures and other permanents, then lands (mirrored for the opponent). */
export function Battlezone({ player, h, mirrored, attackLabels }: { player: PlayerView; h: BoardHandlers; mirrored: boolean; attackLabels: Map<string, string> }) {
  const top = player.battlefield.filter((c) => !c.attachedTo);
  const lands = top.filter((c) => isLand(c) && !isCreature(c));
  const others = top.filter((c) => !lands.includes(c)).sort((a, b) => Number(isCreature(b)) - Number(isCreature(a)));
  const rows = [
    <Row key="o" cards={others} all={player.battlefield} h={h} empty="No creatures or other permanents" label={`${player.name}: permanents`} attackLabels={attackLabels} />,
    <Row key="l" cards={lands} all={player.battlefield} h={h} empty="No lands" label={`${player.name}: lands`} attackLabels={attackLabels} />,
  ];
  return <div className="flex flex-col">{mirrored ? rows.reverse() : rows}</div>;
}

export function HandRow({ cards, h, handSize, hidden }: { cards: CardInstanceView[] | undefined; h: BoardHandlers; handSize: number; hidden?: boolean }) {
  if (!cards || hidden) {
    return (
      <div className="flex items-center gap-1" aria-label={`Hidden hand of ${handSize} cards`}>
        {Array.from({ length: Math.min(handSize, 12) }, (_, i) => (
          <GameCard key={i} size="sm" card={{ instanceId: `h${i}`, ownerId: null, controllerId: null, zone: 'hand', faceDown: true, tapped: false, token: false, visible: false }} />
        ))}
        {handSize > 12 && <span className="text-xs text-ink-3">+{handSize - 12}</span>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-end gap-1.5" aria-label="Your hand">
      {cards.length === 0 && <span className="text-xs text-ink-3">No cards in hand</span>}
      {cards.map((c) => {
        const option = h.offered.byCard.get(c.instanceId);
        return (
          <GameCard
            key={c.instanceId}
            card={c}
            size="lg"
            option={option}
            chosen={h.offered.chosen.has(c.instanceId)}
            onAct={option ? () => h.act(option) : undefined}
            onInspect={() => h.inspect(c)}
            draggable={!!h.dragToPlay}
          />
        );
      })}
    </div>
  );
}
