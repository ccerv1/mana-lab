import * as Dialog from '@radix-ui/react-dialog';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-9 px-3.5 text-sm',
        variant === 'primary' && 'bg-accent-solid text-white hover:brightness-110',
        variant === 'secondary' && 'border border-line-strong bg-surface-2 text-ink hover:bg-surface-3',
        variant === 'ghost' && 'text-ink-2 hover:bg-surface-3 hover:text-ink',
        variant === 'danger' && 'border border-line-strong bg-surface-2 text-critical hover:bg-surface-3',
        className,
      )}
    />
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('rounded-lg border border-line bg-surface', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="truncate text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-ink-2">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A labelled number. The number is the chart. */
export function Stat({ label, value, detail, swatch }: { label: ReactNode; value: ReactNode; detail?: ReactNode; swatch?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-3">
      <div className="flex items-center gap-2 text-xs font-medium text-ink-2">
        {swatch && <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch }} />}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold text-ink">{value}</div>
      {detail && <div className="mt-0.5 text-xs text-ink-2">{detail}</div>}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line-strong px-6 py-12 text-center">
      <div className="text-base font-semibold text-ink">{title}</div>
      {children && <div className="mt-2 max-w-md text-sm text-ink-2">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-ink-2" role="status">
      <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-ink-3 border-t-transparent" />
      {label}
    </span>
  );
}

type Tone = 'neutral' | 'info' | 'good' | 'warning' | 'critical';

const TONE_ICON: Record<Tone, string> = { neutral: '•', info: 'ℹ', good: '✓', warning: '!', critical: '✕' };

/** Status is never color alone: every badge carries an icon and a label. */
export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cx(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium',
        tone === 'neutral' && 'border-line-strong text-ink-2',
        tone === 'info' && 'border-accent/50 text-accent',
        tone === 'good' && 'border-good/50 text-good',
        tone === 'warning' && 'border-warning/50 text-warning',
        tone === 'critical' && 'border-critical/50 text-critical',
      )}
    >
      <span aria-hidden className="text-[10px] leading-none">
        {TONE_ICON[tone]}
      </span>
      {children}
    </span>
  );
}

export function Banner({ tone, children, onClose }: { tone: Exclude<Tone, 'neutral'>; children: ReactNode; onClose?: () => void }) {
  return (
    <div
      role={tone === 'critical' ? 'alert' : 'status'}
      className={cx(
        'mb-4 flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm',
        tone === 'info' && 'border-accent/40 bg-accent/10',
        tone === 'good' && 'border-good/40 bg-good/10',
        tone === 'warning' && 'border-warning/40 bg-warning/10',
        tone === 'critical' && 'border-critical/40 bg-critical/10',
      )}
    >
      <div className="text-ink">{children}</div>
      {onClose && (
        <button type="button" className="text-ink-2 hover:text-ink" onClick={onClose} aria-label="Dismiss">
          ✕
        </button>
      )}
    </div>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          className={cx(
            'fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-lg border border-line-strong bg-surface p-5 shadow-2xl',
            wide ? 'max-w-3xl' : 'max-w-lg',
          )}
        >
          <Dialog.Title className="text-base font-semibold text-ink">{title}</Dialog.Title>
          {description ? (
            <Dialog.Description className="mt-1 text-sm text-ink-2">{description}</Dialog.Description>
          ) : (
            <Dialog.Description className="sr-only">{title}</Dialog.Description>
          )}
          <div className="mt-4">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-3">{hint}</span>}
    </label>
  );
}

const INPUT_BASE = 'rounded-md border border-line-strong bg-surface-2 px-2.5 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none';

/**
 * Input classes with extra utilities. Tailwind emits `w-full` after every numeric width and `h-9`
 * after `h-7`/`h-8`, so appending a width or height to a class list that already has one does not
 * work; the defaults are left out when `extra` sets its own.
 */
export function inputCls(extra = ''): string {
  const own = (prefix: string) => extra.split(/\s+/).some((c) => c.startsWith(prefix));
  return [INPUT_BASE, own('w-') ? '' : 'w-full', own('h-') ? '' : 'h-9', extra].filter(Boolean).join(' ');
}

export const inputClass = inputCls();

export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const p = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className="h-2 w-full overflow-hidden rounded-full bg-surface-3">
      <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${p * 100}%` }} />
    </div>
  );
}
