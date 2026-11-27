import { QueryClient, useQuery } from '@tanstack/react-query';
import { api } from './api';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 5_000, retry: false } },
});

export const keys = {
  info: ['app-info'] as const,
  engine: ['engine'] as const,
  settings: ['settings'] as const,
  decks: ['decks'] as const,
  deck: (id: string) => ['deck', id] as const,
  version: (id: string) => ['version', id] as const,
  experiments: ['experiments'] as const,
  experiment: (id: string) => ['experiment', id] as const,
  results: (id: string, page: number, outcome?: string) => ['results', id, page, outcome ?? 'all'] as const,
  catalog: ['catalog'] as const,
  card: (name: string) => ['card', name] as const,
  lookup: (names: string[]) => ['lookup', ...names] as const,
  search: (q: unknown) => ['search', JSON.stringify(q)] as const,
  collection: (q: unknown) => ['collection', JSON.stringify(q)] as const,
  collectionSummary: ['collection-summary'] as const,
  conflicts: ['conflicts'] as const,
  availability: (versionId: string) => ['availability', versionId] as const,
  sets: ['sets'] as const,
  optimizations: ['optimizations'] as const,
  optimization: (id: string) => ['optimization', id] as const,
};

export const useAppInfo = () => useQuery({ queryKey: keys.info, queryFn: () => api.app.info(), staleTime: Infinity });
export const useEngine = () => useQuery({ queryKey: keys.engine, queryFn: () => api.engine.status() });
export const useSettings = () => useQuery({ queryKey: keys.settings, queryFn: () => api.settings.get() });
export const useDecks = () => useQuery({ queryKey: keys.decks, queryFn: () => api.decks.list() });
export const useDeck = (deckId: string) => useQuery({ queryKey: keys.deck(deckId), queryFn: () => api.decks.get({ deckId }) });
export const useVersion = (versionId: string | undefined) =>
  useQuery({ queryKey: keys.version(versionId ?? ''), queryFn: () => api.decks.version({ versionId: versionId! }), enabled: !!versionId });
export const useCatalog = () => useQuery({ queryKey: keys.catalog, queryFn: () => api.catalog.status() });
export const useCard = (name: string | null) =>
  useQuery({ queryKey: keys.card(name ?? ''), queryFn: () => api.cards.get({ name: name! }), enabled: !!name });
export const useLookup = (names: string[]) => {
  const sorted = [...new Set(names)].sort();
  return useQuery({ queryKey: keys.lookup(sorted), queryFn: () => api.cards.lookup({ names: sorted }), enabled: sorted.length > 0, placeholderData: (prev) => prev });
};
export const useCollectionSummary = () => useQuery({ queryKey: keys.collectionSummary, queryFn: () => api.collection.summary() });
export const useConflicts = () => useQuery({ queryKey: keys.conflicts, queryFn: () => api.collection.conflicts() });
export const useSets = () => useQuery({ queryKey: keys.sets, queryFn: () => api.cards.sets(), staleTime: Infinity });
export const useExperiments = () => useQuery({ queryKey: keys.experiments, queryFn: () => api.experiments.list() });
export const useExperiment = (experimentId: string, live: boolean) =>
  useQuery({
    queryKey: keys.experiment(experimentId),
    queryFn: () => api.experiments.get({ experimentId }),
    refetchInterval: live ? 2_500 : false,
  });
