import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  imageCachePath,
  SCRYFALL_MIN_INTERVAL_MS,
  SCRYFALL_USER_AGENT,
  scryfallImageUrl,
  type PrintingRef,
} from '@mana-lab/card-data';

export type Fetcher = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; headers: { get(name: string): string | null } }>;

export interface ImageCacheOptions {
  dir: string;
  fetch: Fetcher;
  enabled: () => boolean;
  maxBytes: () => number;
  minIntervalMs?: number;
}

/**
 * Card images from Scryfall, downloaded on first use and kept on disk (spec 8.3): nothing is
 * bundled, nothing is fetched twice, requests are spaced to respect Scryfall's limits, and the
 * cache evicts the least recently written files beyond its size budget. Offline (or with downloads
 * disabled) cached images still work and missing ones are reported as unavailable.
 */
export class ImageCache {
  private queue: Promise<void> = Promise.resolve();
  private lastRequest = 0;
  private readonly inflight = new Map<string, Promise<string | null>>();
  private readonly failed = new Map<string, number>();
  private bytes: number | null = null;

  constructor(private readonly options: ImageCacheOptions) {
    mkdirSync(options.dir, { recursive: true });
  }

  /** Path of the cached image, downloading it if allowed. Null when unavailable. */
  async get(ref: PrintingRef): Promise<string | null> {
    const rel = imageCachePath(ref);
    const file = path.join(this.options.dir, rel);
    if (existsSync(file)) return file;
    if (!this.options.enabled()) return null;
    const failedAt = this.failed.get(rel);
    if (failedAt && Date.now() - failedAt < 10 * 60_000) return null;
    const existing = this.inflight.get(rel);
    if (existing) return existing;
    const job = this.download(ref, file, rel).finally(() => this.inflight.delete(rel));
    this.inflight.set(rel, job);
    return job;
  }

  private download(ref: PrintingRef, file: string, rel: string): Promise<string | null> {
    const run = async (): Promise<string | null> => {
      const wait = this.lastRequest + (this.options.minIntervalMs ?? SCRYFALL_MIN_INTERVAL_MS) - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastRequest = Date.now();
      try {
        const res = await this.options.fetch(scryfallImageUrl(ref), {
          headers: { 'User-Agent': SCRYFALL_USER_AGENT, Accept: 'image/jpeg,image/png;q=0.9,*/*;q=0.5' },
        });
        const type = res.headers.get('content-type') ?? '';
        if (!res.ok || !type.startsWith('image/')) {
          this.failed.set(rel, Date.now());
          return null;
        }
        const data = Buffer.from(await res.arrayBuffer());
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, data);
        this.account(data.length);
        return file;
      } catch {
        this.failed.set(rel, Date.now());
        return null;
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Downloads the images of many printings for offline use, one request at a time (the same
   * spacing as on-demand downloads). Already cached images are skipped.
   */
  async prefetch(refs: readonly PrintingRef[], onProgress: (p: { done: number; total: number; downloaded: number; failed: number }) => void = () => {}) {
    let done = 0;
    let downloaded = 0;
    let failed = 0;
    let cached = 0;
    for (const ref of refs) {
      if (existsSync(path.join(this.options.dir, imageCachePath(ref)))) cached++;
      else if (await this.get(ref)) downloaded++;
      else failed++;
      done++;
      if (done % 5 === 0 || done === refs.length) onProgress({ done, total: refs.length, downloaded, failed });
    }
    return { total: refs.length, cached, downloaded, failed };
  }

  read(file: string): Buffer {
    return readFileSync(file);
  }

  private files(): Array<{ file: string; size: number; mtime: number }> {
    const out: Array<{ file: string; size: number; mtime: number }> = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, name.name);
        if (name.isDirectory()) walk(p);
        else {
          const st = statSync(p);
          out.push({ file: p, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    walk(this.options.dir);
    return out;
  }

  usage(): { files: number; bytes: number } {
    const f = this.files();
    this.bytes = f.reduce((n, x) => n + x.size, 0);
    return { files: f.length, bytes: this.bytes };
  }

  private account(added: number): void {
    if (this.bytes === null) this.usage();
    else this.bytes += added;
    if ((this.bytes ?? 0) <= this.options.maxBytes()) return;
    // Evict oldest files down to 90% of the budget.
    const files = this.files().sort((a, b) => a.mtime - b.mtime);
    let total = files.reduce((n, x) => n + x.size, 0);
    for (const f of files) {
      if (total <= this.options.maxBytes() * 0.9) break;
      unlinkSync(f.file);
      total -= f.size;
    }
    this.bytes = total;
  }

  clear(): void {
    for (const f of this.files()) unlinkSync(f.file);
    this.bytes = 0;
  }
}
