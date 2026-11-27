import { useEffect } from 'react';
import { create } from 'zustand';
import type { ExperimentProgress } from '../../../shared/api';
import type { OptimizationProgress } from '../../../shared/optimizer';
import { api } from './api';
import { keys, queryClient } from './queries';
import { usePlay } from './play';
import { navigate } from './router';

interface ProgressState {
  byId: Record<string, ExperimentProgress>;
}

/** Live progress pushed by the main process while experiments run. */
export const useProgress = create<ProgressState>(() => ({ byId: {} }));

/** Live progress of running optimizations. */
export const useOptimizerProgress = create<{ byId: Record<string, OptimizationProgress> }>(() => ({ byId: {} }));

let lastListRefresh = 0;
const lastOptimizationRefresh: Record<string, number> = {};

/** Subscribes once to main-process events and keeps cached queries fresh. */
export function useAppEvents(): void {
  useEffect(
    () =>
      api.onEvent((event) => {
        switch (event.type) {
          case 'engine.status':
            queryClient.setQueryData(keys.engine, event.status);
            break;
          case 'experiment.progress': {
            useProgress.setState((s) => ({ byId: { ...s.byId, [event.progress.experimentId]: event.progress } }));
            const now = Date.now();
            if (now - lastListRefresh > 2_000) {
              lastListRefresh = now;
              void queryClient.invalidateQueries({ queryKey: keys.experiments });
            }
            break;
          }
          case 'experiment.finished':
            useProgress.setState((s) => {
              const current = s.byId[event.experimentId];
              return current ? { byId: { ...s.byId, [event.experimentId]: { ...current, status: event.status, activeWorkers: 0, etaSeconds: null } } } : s;
            });
            void queryClient.invalidateQueries({ queryKey: keys.experiments });
            void queryClient.invalidateQueries({ queryKey: keys.experiment(event.experimentId) });
            void queryClient.invalidateQueries({ queryKey: ['results', event.experimentId] });
            break;
          case 'optimization.progress': {
            const id = event.progress.optimizationId;
            const prev = useOptimizerProgress.getState().byId[id];
            useOptimizerProgress.setState((s) => ({ byId: { ...s.byId, [id]: event.progress } }));
            // Refresh the page when the phase changes, otherwise at most every 3 s.
            const now = Date.now();
            if (prev?.phase !== event.progress.phase || now - (lastOptimizationRefresh[id] ?? 0) > 3_000) {
              lastOptimizationRefresh[id] = now;
              void queryClient.invalidateQueries({ queryKey: keys.optimization(id) });
              void queryClient.invalidateQueries({ queryKey: keys.optimizations });
            }
            break;
          }
          case 'optimization.finished':
            useOptimizerProgress.setState((s) => {
              const cur = s.byId[event.optimizationId];
              return cur ? { byId: { ...s.byId, [event.optimizationId]: { ...cur, status: event.status, message: event.error } } } : s;
            });
            void queryClient.invalidateQueries({ queryKey: keys.optimization(event.optimizationId) });
            void queryClient.invalidateQueries({ queryKey: keys.optimizations });
            break;
          case 'catalog.status':
            queryClient.setQueryData(keys.catalog, event.status);
            if (event.status.state === 'ready') {
              void queryClient.invalidateQueries({ queryKey: ['search'] });
              void queryClient.invalidateQueries({ queryKey: ['lookup'] });
              void queryClient.invalidateQueries({ queryKey: keys.sets });
              void queryClient.invalidateQueries({ queryKey: ['version'] });
            }
            break;
          case 'collection.changed':
            for (const k of ['collection', 'collection-summary', 'conflicts', 'availability', 'search', 'lookup', 'card']) {
              void queryClient.invalidateQueries({ queryKey: [k] });
            }
            break;
          case 'play.started':
          case 'play.state':
          case 'play.decision':
          case 'play.events':
          case 'play.message':
          case 'play.reveal':
          case 'play.failed':
          case 'play.closed':
            usePlay.getState().apply(event);
            break;
          case 'play.completed':
            usePlay.getState().apply(event);
            void queryClient.invalidateQueries({ queryKey: ['play-history'] });
            break;
          case 'navigate':
            navigate({ name: event.route });
            break;
          case 'decks.changed':
            void queryClient.invalidateQueries({ queryKey: ['conflicts'] });
            void queryClient.invalidateQueries({ queryKey: ['availability'] });
            void queryClient.invalidateQueries({ queryKey: ['lookup'] });
            void queryClient.invalidateQueries({ queryKey: keys.decks });
            void queryClient.invalidateQueries({ queryKey: ['deck'] });
            void queryClient.invalidateQueries({ queryKey: ['version'] });
            break;
        }
      }),
    [],
  );
}
