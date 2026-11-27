import type { ManaLabApi } from '../../../shared/api';

declare global {
  interface Window {
    manaLab: ManaLabApi;
  }
}

/** The preload bridge. The renderer has no other access to the system. */
export const api: ManaLabApi = window.manaLab;
