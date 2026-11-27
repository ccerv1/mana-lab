import type { ReactNode } from 'react';
import { api } from '../lib/api';
import { usePlay } from '../lib/play';
import { useEngine } from '../lib/queries';
import { CatalogNotice } from './CardSearch';
import { useRouter, type Route } from '../lib/router';
import { cx, Spinner } from './ui';

const NAV: Array<{ label: string; route: Route; match: Route['name'][]; disabled?: string }> = [
  { label: 'Home', route: { name: 'home' }, match: ['home'] },
  { label: 'Collection', route: { name: 'collection' }, match: ['collection'] },
  { label: 'Decks', route: { name: 'decks' }, match: ['decks', 'deck', 'deck-edit', 'deck-compare'] },
  { label: 'Play', route: { name: 'play' }, match: ['play', 'replay'] },
  { label: 'Laboratory', route: { name: 'lab' }, match: ['lab', 'new-experiment', 'experiment'] },
  { label: 'Optimize', route: { name: 'optimize' }, match: ['optimize', 'new-optimization', 'optimization'] },
  { label: 'Settings', route: { name: 'settings' }, match: ['settings'] },
];

function EngineIndicator() {
  const { data: status } = useEngine();
  if (!status) return null;
  const caps = status.capabilities;
  return (
    <div className="border-t border-line px-4 py-3 text-xs">
      <div className="mb-1 font-medium text-ink-2">Forge engine</div>
      {status.state === 'starting' && <Spinner label="Starting…" />}
      {status.state === 'ready' && (
        <div className="flex items-center gap-1.5 text-good">
          <span aria-hidden>✓</span>
          <span>Ready</span>
        </div>
      )}
      {status.state === 'stopped' && <div className="text-ink-2">Stopped</div>}
      {status.state === 'error' && (
        <div>
          <div className="flex items-center gap-1.5 text-critical">
            <span aria-hidden>✕</span>
            <span>Unavailable</span>
          </div>
          <button type="button" className="mt-1 text-accent hover:underline" onClick={() => void api.engine.start()}>
            Retry
          </button>
        </div>
      )}
      {caps && (
        <div className="mt-1 text-ink-3" title={`Forge commit ${caps.forgeCommit}`}>
          Forge {caps.forgeVersion} · {caps.forgeCommit.slice(0, 8)}
        </div>
      )}
      {status.activeWorkers > 0 && <div className="mt-1 text-ink-2">{status.activeWorkers} simulation worker(s)</div>}
    </div>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const route = useRouter((s) => s.route);
  const navigate = useRouter((s) => s.navigate);
  const game = usePlay((s) => s.snapshot);
  const gameLive = !!game && !game.completed && !game.error;
  const fullBleed = (route.name === 'play' && !!game) || route.name === 'replay';
  return (
    <div className="flex h-full">
      <nav className="flex w-52 shrink-0 flex-col border-r border-line bg-surface" aria-label="Main">
        <div className="px-4 pb-3 pt-4">
          <div className="text-base font-semibold tracking-tight text-ink">Mana Lab</div>
          <div className="text-xs text-ink-3">Deck laboratory</div>
        </div>
        <ul className="flex-1 space-y-0.5 px-2">
          {NAV.map((item) => {
            const active = item.match.includes(route.name);
            return (
              <li key={item.label}>
                <button
                  type="button"
                  onClick={() => navigate(item.route)}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm',
                    active ? 'bg-surface-3 font-medium text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                  )}
                >
                  <span>{item.label}</span>
                  {item.route.name === 'play' && gameLive && (
                    <span className="text-[10px] uppercase tracking-wide text-accent" title="A game is in progress">
                      ● Live
                    </span>
                  )}
                  {item.disabled && <span className="text-[10px] uppercase tracking-wide text-ink-3">{item.disabled}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <EngineIndicator />
      </nav>
      {fullBleed ? (
        <main className="min-w-0 flex-1 overflow-hidden">{children}</main>
      ) : (
        <main className="min-w-0 flex-1 overflow-y-auto">
          <div className={cx('mx-auto px-6 py-6', route.name === 'deck-edit' ? 'max-w-[1720px]' : 'max-w-6xl')}>
            <CatalogNotice />
            {children}
          </div>
        </main>
      )}
    </div>
  );
}
