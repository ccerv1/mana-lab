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
};

export const useAppInfo = () => useQuery({ queryKey: keys.info, queryFn: () => api.app.info(), staleTime: Infinity });
export const useEngine = () => useQuery({ queryKey: keys.engine, queryFn: () => api.engine.status() });
export const useSettings = () => useQuery({ queryKey: keys.settings, queryFn: () => api.settings.get() });
export const useDecks = () => useQuery({ queryKey: keys.decks, queryFn: () => api.decks.list() });
export const useDeck = (deckId: string) => useQuery({ queryKey: keys.deck(deckId), queryFn: () => api.decks.get({ deckId }) });
export const useVersion = (versionId: string | undefined) =>
  useQuery({ queryKey: keys.version(versionId ?? ''), queryFn: () => api.decks.version({ versionId: versionId! }), enabled: !!versionId });
export const useExperiments = () => useQuery({ queryKey: keys.experiments, queryFn: () => api.experiments.list() });
export const useExperiment = (experimentId: string, live: boolean) =>
  useQuery({
    queryKey: keys.experiment(experimentId),
    queryFn: () => api.experiments.get({ experimentId }),
    refetchInterval: live ? 2_500 : false,
  });
