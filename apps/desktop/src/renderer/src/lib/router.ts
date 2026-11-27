import { create } from 'zustand';

export type Route =
  | { name: 'home' }
  | { name: 'collection' }
  | { name: 'decks' }
  | { name: 'deck'; deckId: string; versionId?: string }
  | { name: 'deck-edit'; deckId?: string; versionId?: string; notice?: string }
  | { name: 'deck-compare'; versionA?: string; versionB?: string }
  | { name: 'play' }
  | { name: 'replay'; kind: 'played' | 'simulation'; id: string }
  | { name: 'lab' }
  | { name: 'new-experiment'; deckAId?: string; deckVersionAId?: string }
  | { name: 'experiment'; experimentId: string }
  | { name: 'optimize' }
  | { name: 'new-optimization'; deckId?: string; versionId?: string }
  | { name: 'optimization'; optimizationId: string }
  | { name: 'settings' };

interface RouterState {
  route: Route;
  history: Route[];
  navigate(route: Route): void;
  /** Replaces the current screen without adding a history entry. */
  replace(route: Route): void;
  back(): void;
}

/** A small in-memory router: the app has a handful of screens and no URLs to share. */
export const useRouter = create<RouterState>((set) => ({
  route: { name: 'home' },
  history: [],
  navigate: (route) => set((s) => ({ route, history: [...s.history.slice(-30), s.route] })),
  replace: (route) => set({ route }),
  back: () =>
    set((s) => {
      const prev = s.history.at(-1);
      return prev ? { route: prev, history: s.history.slice(0, -1) } : s;
    }),
}));

export const navigate = (route: Route) => useRouter.getState().navigate(route);
