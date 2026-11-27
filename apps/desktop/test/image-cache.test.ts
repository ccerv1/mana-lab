import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ImageCache, type Fetcher } from '../src/main/image-cache.js';

// Test double for the HTTP client (no network in unit tests).
function fakeFetch(log: string[], ok = true): Fetcher {
  return async (url, init) => {
    log.push(`${url} ${init.headers['User-Agent']}`);
    return {
      ok,
      status: ok ? 200 : 404,
      headers: { get: (h: string) => (h === 'content-type' ? (ok ? 'image/jpeg' : 'application/json') : null) },
      arrayBuffer: async () => new Uint8Array(1000).buffer,
    };
  };
}

describe('ImageCache', () => {
  it('downloads once, identifies itself, and serves from disk afterwards', async () => {
    const log: string[] = [];
    const cache = new ImageCache({ dir: mkdtempSync(path.join(tmpdir(), 'img-')), fetch: fakeFetch(log), enabled: () => true, maxBytes: () => 1e9, minIntervalMs: 0 });
    const a = await cache.get({ name: 'Black Lotus', scryfallSet: 'lea', collectorNumber: '232' });
    const b = await cache.get({ name: 'Black Lotus', scryfallSet: 'lea', collectorNumber: '232' });
    expect(a).toBe(b);
    expect(a && existsSync(a)).toBe(true);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('https://api.scryfall.com/cards/lea/232?format=image');
    expect(log[0]).toContain('ManaLab/');
  });

  it('does nothing when downloads are disabled and remembers failures', async () => {
    const log: string[] = [];
    const off = new ImageCache({ dir: mkdtempSync(path.join(tmpdir(), 'img-')), fetch: fakeFetch(log), enabled: () => false, maxBytes: () => 1e9 });
    expect(await off.get({ name: 'Island' })).toBeNull();
    const bad = new ImageCache({ dir: mkdtempSync(path.join(tmpdir(), 'img-')), fetch: fakeFetch(log, false), enabled: () => true, maxBytes: () => 1e9, minIntervalMs: 0 });
    expect(await bad.get({ name: 'Nope' })).toBeNull();
    expect(await bad.get({ name: 'Nope' })).toBeNull();
    expect(log).toHaveLength(1);
  });

  it('evicts old images beyond the size budget', async () => {
    const cache = new ImageCache({ dir: mkdtempSync(path.join(tmpdir(), 'img-')), fetch: fakeFetch([]), enabled: () => true, maxBytes: () => 2500, minIntervalMs: 0 });
    for (const n of ['1', '2', '3', '4']) await cache.get({ name: 'x', scryfallSet: 'lea', collectorNumber: n });
    expect(cache.usage().bytes).toBeLessThanOrEqual(2500);
  });

  it('prefetches printings for offline use, skipping cached ones', async () => {
    const log: string[] = [];
    const cache = new ImageCache({ dir: mkdtempSync(path.join(tmpdir(), 'img-')), fetch: fakeFetch(log), enabled: () => true, maxBytes: () => 1e9, minIntervalMs: 0 });
    await cache.get({ name: 'Island', scryfallSet: 'lea', collectorNumber: '288' });
    const progress: number[] = [];
    const r = await cache.prefetch(
      [
        { name: 'Island', scryfallSet: 'lea', collectorNumber: '288' },
        { name: 'Counterspell', scryfallSet: 'lea', collectorNumber: '54' },
        { name: 'Brainstorm', scryfallSet: null, collectorNumber: null },
      ],
      (p) => progress.push(p.done),
    );
    expect(r).toEqual({ total: 3, cached: 1, downloaded: 2, failed: 0 });
    expect(log).toHaveLength(3); // one on-demand download, two prefetched
    expect(progress.at(-1)).toBe(3);
  });
});
