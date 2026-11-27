import type { DecisionOption, DecisionRequest } from '@mana-lab/domain';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { answer, click, isSupportedDecision, type OfferedOptions } from '../../lib/play';
import { Badge, Button, cx, inputClass } from '../ui';

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      {title && <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">{title}</div>}
      {children}
    </div>
  );
}

function DialogFrame({ d, onSubmit, canSubmit, submitLabel = 'Confirm', children }: { d: DecisionRequest; onSubmit: () => void; canSubmit: boolean; submitLabel?: string; children: ReactNode }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) onSubmit();
  };
  return (
    <form onSubmit={submit} className="space-y-3" data-testid="decision-dialog" data-kind={d.kind}>
      {children}
      <div className="flex justify-end gap-2">
        {d.cancellable && (
          <Button variant="ghost" data-dialog-cancel onClick={() => void answer(d, { cancelled: true })}>
            Cancel
          </Button>
        )}
        <button type="submit" data-dialog-submit disabled={!canSubmit} className="inline-flex h-9 items-center rounded-md bg-accent-solid px-3.5 text-sm font-medium text-white hover:brightness-110 disabled:opacity-45">
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

function ChoiceDialog({ d, onHover }: { d: DecisionRequest; onHover: (o: DecisionOption | null) => void }) {
  const min = d.minSelections ?? 1;
  const max = Math.max(1, d.maxSelections ?? 1);
  const [sel, setSel] = useState<string[]>([]);
  const single = max === 1;
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : single ? [id] : s.length < max ? [...s, id] : s));
  const can = sel.length >= min && sel.length <= max;
  return (
    <DialogFrame d={d} canSubmit={can} onSubmit={() => void answer(d, { selectedOptionIds: sel })} submitLabel={sel.length === 0 && min === 0 ? 'Choose none' : 'Confirm'}>
      <div className="text-[11px] text-ink-3">{single ? (min === 0 ? 'Choose one or none' : 'Choose one') : `Choose ${min === max ? max : `${min}–${max}`}`}</div>
      <ul className="max-h-64 space-y-1 overflow-y-auto" role="listbox" aria-multiselectable={!single}>
        {d.options.map((o, i) => {
          const on = sel.includes(o.id);
          return (
            <li key={o.id}>
              <button
                type="button"
                role="option"
                aria-selected={on}
                autoFocus={i === 0}
                disabled={o.disabled}
                onClick={() => toggle(o.id)}
                onDoubleClick={() => single && min <= 1 && !o.disabled && void answer(d, { selectedOptionIds: [o.id] })}
                onMouseEnter={() => onHover(o)}
                onMouseLeave={() => onHover(null)}
                className={cx('w-full rounded-md border px-2 py-1.5 text-left text-sm', on ? 'border-accent bg-accent/15 text-ink' : 'border-line text-ink hover:bg-surface-3', o.disabled && 'opacity-45')}
              >
                {single ? (on ? '● ' : '○ ') : on ? '☑ ' : '☐ '}
                {o.label}
              </button>
            </li>
          );
        })}
      </ul>
    </DialogFrame>
  );
}

function OrderDialog({ d }: { d: DecisionRequest }) {
  const [order, setOrder] = useState(d.options);
  const move = (i: number, dir: -1 | 1) =>
    setOrder((o) => {
      const j = i + dir;
      if (j < 0 || j >= o.length) return o;
      const n = [...o];
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  return (
    <DialogFrame d={d} canSubmit onSubmit={() => void answer(d, { selectedOptionIds: order.map((o) => o.id) })}>
      <div className="text-[11px] text-ink-3">First in the list = {String(d.metadata.topLabel ?? 'first')}. Use the arrows to reorder.</div>
      <ol className="space-y-1">
        {order.map((o, i) => (
          <li key={o.id} className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-sm text-ink">
            <span className="tnum w-5 text-ink-3">{i + 1}.</span>
            <span className="min-w-0 flex-1 truncate">{o.label}</span>
            <Button size="sm" variant="ghost" aria-label={`Move ${o.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>
              ↑
            </Button>
            <Button size="sm" variant="ghost" aria-label={`Move ${o.label} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}>
              ↓
            </Button>
          </li>
        ))}
      </ol>
    </DialogFrame>
  );
}

function NumberDialog({ d }: { d: DecisionRequest }) {
  const min = d.minValue ?? 0;
  // X costs come with an effectively unbounded maximum from Forge; only show real limits.
  const max = d.maxValue !== undefined && d.maxValue < 1_000_000 ? d.maxValue : null;
  const [v, setV] = useState(String(min));
  const n = Number.parseInt(v, 10);
  const ok = Number.isFinite(n) && n >= min && (max === null || n <= max);
  return (
    <DialogFrame d={d} canSubmit={ok} onSubmit={() => void answer(d, { numberValue: n })}>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" aria-label="Decrease" onClick={() => setV(String(Math.max(min, (Number.isFinite(n) ? n : min) - 1)))}>
          −
        </Button>
        <input aria-label="Number" autoFocus inputMode="numeric" className={`${inputClass} w-24 text-center`} value={v} onChange={(e) => setV(e.target.value)} />
        <Button size="sm" variant="ghost" aria-label="Increase" onClick={() => setV(String(Math.min(max ?? Infinity, (Number.isFinite(n) ? n : min) + 1)))}>
          +
        </Button>
      </div>
      <div className="text-[11px] text-ink-3">{max === null ? `At least ${min}. Forge checks whether you can pay for it.` : `Between ${min} and ${max}.`}</div>
    </DialogFrame>
  );
}

function ConfirmDialog({ d }: { d: DecisionRequest }) {
  if (d.options.length > 0) {
    return (
      <div className="flex flex-wrap justify-end gap-2" data-testid="decision-dialog" data-kind={d.kind}>
        {d.options.map((o, i) => (
          <Button key={o.id} variant={i === 0 ? 'primary' : 'secondary'} autoFocus={i === 0} disabled={o.disabled} {...(i === 0 ? { 'data-dialog-submit': true } : {})} onClick={() => void answer(d, { selectedOptionIds: [o.id] })}>
            {o.label}
          </Button>
        ))}
      </div>
    );
  }
  return (
    <div className="flex justify-end gap-2" data-testid="decision-dialog" data-kind={d.kind}>
      <Button variant="secondary" data-dialog-cancel onClick={() => void answer(d, { confirmed: false })}>
        No
      </Button>
      <Button variant="primary" autoFocus data-dialog-submit onClick={() => void answer(d, { confirmed: true })}>
        Yes
      </Button>
    </div>
  );
}

function TextDialog({ d }: { d: DecisionRequest }) {
  const [v, setV] = useState('');
  return (
    <DialogFrame d={d} canSubmit onSubmit={() => void answer(d, { textValue: v })}>
      <input aria-label="Answer" autoFocus className={inputClass} value={v} onChange={(e) => setV(e.target.value)} />
    </DialogFrame>
  );
}

function DivideDialog({ d }: { d: DecisionRequest }) {
  const amount = typeof d.metadata.amount === 'number' ? d.metadata.amount : 0;
  const atLeastOne = d.metadata.atLeastOne === true;
  const [values, setValues] = useState<Record<string, number>>(() => Object.fromEntries(d.options.map((o, i) => [o.id, i === 0 ? amount : 0])));
  const total = Object.values(values).reduce((a, b) => a + b, 0);
  const ok = total === amount && (!atLeastOne || Object.values(values).every((v) => v >= 1));
  return (
    <DialogFrame d={d} canSubmit={ok} onSubmit={() => void answer(d, { assignments: values })}>
      <div className="text-[11px] text-ink-3">
        Divide {amount}: {total} assigned{atLeastOne ? ', at least 1 each' : ''}.
      </div>
      {d.options.map((o) => (
        <label key={o.id} className="flex items-center justify-between gap-2 text-sm text-ink">
          <span className="truncate">{o.label}</span>
          <input
            type="number"
            min={0}
            max={amount}
            className={`${inputClass} w-20`}
            value={values[o.id] ?? 0}
            onChange={(e) => setValues({ ...values, [o.id]: Math.max(0, Number.parseInt(e.target.value, 10) || 0) })}
          />
        </label>
      ))}
    </DialogFrame>
  );
}

/**
 * Combat damage (Forge's assignment dialog, replaced): the targets in Forge's order with the lethal
 * amount Forge computed for each. Forge's bridge checks the order and rejects an invalid assignment
 * with its reason; this form only collects numbers.
 */
function CombatDamageDialog({ d }: { d: DecisionRequest }) {
  const amount = typeof d.metadata.damage === 'number' ? d.metadata.damage : 0;
  const targets = (Array.isArray(d.metadata.targets) ? d.metadata.targets : []) as string[];
  const lethal = (d.metadata.lethal ?? {}) as Record<string, number>;
  const option = (id: string) => d.options.find((o) => o.id === id);
  // Start from lethal damage in Forge's order, the rest on the last target (like Forge's dialog).
  const [values, setValues] = useState<Record<string, number>>(() => {
    let left = amount;
    const v: Record<string, number> = {};
    for (const t of targets) {
      const n = Math.min(left, t === 'defender' ? 0 : (lethal[t] ?? 0));
      v[t] = n;
      left -= n;
    }
    const last = targets.at(-1);
    if (last && left > 0) v[last] = (v[last] ?? 0) + left;
    return v;
  });
  const total = Object.values(values).reduce((a, b) => a + b, 0);
  return (
    <div className="space-y-2" data-testid="decision-dialog" data-kind="assign_damage">
      <div className="text-[11px] text-ink-3">
        {total} of {amount} assigned{d.metadata.ordered === true ? '; in this order, each blocker needs lethal damage before the next' : ''}
        {d.metadata.deathtouch === true ? ' (deathtouch: 1 is lethal)' : ''}.
      </div>
      {targets.map((t) => (
        <label key={t} className="flex items-center justify-between gap-2 text-sm text-ink">
          <span className="truncate">
            {option(t)?.label ?? t}
            {t !== 'defender' && <span className="ml-1 text-[11px] text-ink-3">lethal {lethal[t] ?? '?'}</span>}
          </span>
          <input
            type="number"
            aria-label={`Damage to ${option(t)?.label ?? t}`}
            min={0}
            max={amount}
            className={`${inputClass} w-20`}
            value={values[t] ?? 0}
            onChange={(e) => setValues({ ...values, [t]: Math.max(0, Number.parseInt(e.target.value, 10) || 0) })}
          />
        </label>
      ))}
      <div className="flex flex-wrap justify-end gap-2">
        {option('skip') && (
          <Button variant="ghost" onClick={() => void answer(d, { selectedOptionIds: ['skip'] })}>
            Assign another first
          </Button>
        )}
        <Button variant="secondary" onClick={() => void answer(d, { selectedOptionIds: ['auto'] })}>
          Forge's recommendation
        </Button>
        <Button variant="primary" data-dialog-submit disabled={total !== amount} onClick={() => void answer(d, { assignments: values })}>
          Assign
        </Button>
      </div>
    </div>
  );
}

function DialogBody({ d, onHover }: { d: DecisionRequest; onHover: (o: DecisionOption | null) => void }) {
  switch (d.kind) {
    case 'choose_cards':
    case 'choose_option':
      return <ChoiceDialog key={d.decisionId} d={d} onHover={onHover} />;
    case 'order_items':
      return <OrderDialog key={d.decisionId} d={d} />;
    case 'choose_number':
      return <NumberDialog key={d.decisionId} d={d} />;
    case 'confirm':
      return <ConfirmDialog key={d.decisionId} d={d} />;
    case 'input_text':
      return <TextDialog key={d.decisionId} d={d} />;
    case 'assign_damage':
      if (d.metadata.manualAssignmentSupported === true) return <CombatDamageDialog key={d.decisionId} d={d} />;
      return d.options.length > 0 && d.metadata.amount === undefined ? <ChoiceDialog key={d.decisionId} d={{ ...d, minSelections: 1, maxSelections: 1 }} onHover={onHover} /> : <DivideDialog key={d.decisionId} d={d} />;
    default:
      return null;
  }
}

export function UnsupportedDecision({ d, onConcede, onAbandon }: { d: DecisionRequest; onConcede: () => void; onAbandon: () => void }) {
  useEffect(() => {
    console.error('[mana-lab] unsupported decision', d);
  }, [d]);
  return (
    <div role="alert" className="space-y-2 rounded-md border border-critical/60 p-3 text-sm" data-testid="unsupported-decision">
      <Badge tone="critical">Unsupported decision</Badge>
      <p className="text-ink">
        Forge asked a question this version of Mana Lab cannot show: <code className="font-mono text-xs">{d.interaction}:{d.kind}</code>
        {typeof d.metadata.forgeInput === 'string' ? ` (${d.metadata.forgeInput})` : ''}. Nothing was answered for you.
      </p>
      <p className="whitespace-pre-line text-xs text-ink-2">{d.prompt}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={onConcede}>
          Concede
        </Button>
        <Button size="sm" variant="danger" onClick={onAbandon}>
          Abandon game
        </Button>
      </div>
    </div>
  );
}

/** The open decision: Forge's prompt text, its buttons, and every option it offered. */
export function DecisionPanel({
  d,
  offered,
  onHoverOption,
  onConcede,
  onAbandon,
  playerName,
  submitting,
}: {
  d: DecisionRequest;
  offered: OfferedOptions;
  onHoverOption: (o: DecisionOption | null) => void;
  onConcede: () => void;
  onAbandon: () => void;
  playerName?: string;
  submitting: boolean;
}) {
  if (!isSupportedDecision(d)) return <UnsupportedDecision d={d} onConcede={onConcede} onAbandon={onAbandon} />;
  const promptText = d.prompt.trim();
  const rejected = d.metadata.previousActionRejected === true;
  return (
    <div className={cx('space-y-3', submitting && 'pointer-events-none opacity-60')} data-testid="decision" data-kind={d.kind} data-interaction={d.interaction} data-decision-id={d.decisionId}>
      {playerName && <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">{playerName} to act</div>}
      <p className="whitespace-pre-line text-sm text-ink" data-testid="decision-prompt">
        {promptText || 'Forge is waiting for you.'}
      </p>
      {rejected && (
        <div className="text-xs text-warning">
          <span aria-hidden>! </span>Forge did not accept that: {String(d.metadata.rejectionReason ?? 'not allowed right now')}
        </div>
      )}
      {d.interaction === 'prompt' ? (
        <>
          {offered.buttons.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {offered.buttons
                .filter((b) => !(b.disabled && !b.label))
                .map((b) => (
                  <Button
                    key={b.id}
                    variant={b.id === 'button:ok' ? 'primary' : 'secondary'}
                    disabled={b.disabled}
                    data-testid={b.id === 'button:ok' ? 'prompt-ok' : 'prompt-cancel'}
                    title={b.id === 'button:ok' ? (d.kind === 'priority' ? 'Space or Enter' : 'Enter') : d.kind === 'priority' ? undefined : 'Escape'}
                    onClick={() => void click(d, b.id)}
                  >
                    {b.label || (b.id === 'button:ok' ? 'OK' : 'Cancel')}
                  </Button>
                ))}
            </div>
          )}
          {offered.mana.length > 0 && (
            <Section title="Floating mana">
              <div className="flex flex-wrap gap-1.5">
                {offered.mana.map((m) => (
                  <Button key={m.id} size="sm" onClick={() => void click(d, m.id)}>
                    {m.label}
                  </Button>
                ))}
              </div>
            </Section>
          )}
          <PromptChoices d={d} offered={offered} onHover={onHoverOption} />
        </>
      ) : (
        <DialogBody d={d} onHover={onHoverOption} />
      )}
    </div>
  );
}

function PromptChoices({ d, offered, onHover }: { d: DecisionRequest; offered: OfferedOptions; onHover: (o: DecisionOption | null) => void }) {
  // At priority Forge marks every card it would accept a click on; list the ones with an action.
  const choices = d.options.filter((o) => !o.id.startsWith('button:') && !o.id.startsWith('mana:') && (d.kind !== 'priority' || o.label.includes(':')));
  if (!choices.length) return null;
  return (
    <Section title={d.kind === 'priority' ? 'You can' : 'Choices'}>
      <ul className="max-h-52 space-y-1 overflow-y-auto" data-testid="prompt-choices">
        {choices.map((o) => {
          const chosen = offered.chosen.has(o.id.split(':')[1] ?? '');
          return (
            <li key={o.id}>
              <button
                type="button"
                disabled={o.disabled}
                onClick={() => void click(d, o.id)}
                onMouseEnter={() => onHover(o)}
                onMouseLeave={() => onHover(null)}
                className={cx('w-full rounded-md border px-2 py-1 text-left text-xs', chosen ? 'border-accent bg-accent/15 text-ink' : 'border-line text-ink hover:bg-surface-3')}
              >
                {chosen ? '✓ ' : ''}
                {o.label}
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
