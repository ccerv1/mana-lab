/**
 * Scryfall is used only for card images (spec 8.1); Forge provides everything else. These helpers
 * build image URLs for a printing. Scryfall asks clients to identify themselves, send an Accept
 * header and stay under ~10 requests per second, and to cache what they download.
 */

export const SCRYFALL_USER_AGENT = 'ManaLab/0.2 (local desktop deck laboratory)';
export const SCRYFALL_MIN_INTERVAL_MS = 120;

export interface PrintingRef {
  name: string;
  /** Scryfall set code (Forge editions carry it; falls back to Forge's code). */
  scryfallSet?: string | null;
  collectorNumber?: string | null;
}

export type ImageVersion = 'small' | 'normal' | 'large';

export function scryfallImageUrl(p: PrintingRef, version: ImageVersion = 'normal'): string {
  const set = p.scryfallSet?.toLowerCase();
  if (set && p.collectorNumber) {
    return `https://api.scryfall.com/cards/${encodeURIComponent(set)}/${encodeURIComponent(p.collectorNumber)}?format=image&version=${version}`;
  }
  const q = new URLSearchParams({ exact: p.name, format: 'image', version });
  if (set) q.set('set', set);
  return `https://api.scryfall.com/cards/named?${q.toString()}`;
}

/** Stable relative cache path for a printing's image. */
export function imageCachePath(p: PrintingRef, version: ImageVersion = 'normal'): string {
  const slug = (s: string) => s.normalize('NFKD').replace(/[^\w.-]+/g, '_').toLowerCase().slice(0, 80) || '_';
  const set = slug(p.scryfallSet ?? 'any');
  const id = p.collectorNumber ? slug(p.collectorNumber) : slug(p.name);
  return `${version}/${set}/${id}.jpg`;
}
