import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Crash recovery (spec Phase 6). A marker file exists while the app runs and is removed on a clean
 * quit; finding it at startup means the previous session ended unexpectedly (crash, power loss,
 * force quit). Interrupted experiments, optimizations and games are already resumable or marked;
 * the marker only lets the app say so.
 */

const MARKER = 'session.json';

export interface PreviousSession {
  /** True when the previous session did not quit cleanly. */
  unclean: boolean;
  startedAt: string | null;
}

export function beginSession(dataDir: string, now = new Date()): PreviousSession {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, MARKER);
  let previous: PreviousSession = { unclean: false, startedAt: null };
  if (existsSync(file)) {
    try {
      const m = JSON.parse(readFileSync(file, 'utf8')) as { startedAt?: string };
      previous = { unclean: true, startedAt: m.startedAt ?? null };
    } catch {
      previous = { unclean: true, startedAt: null };
    }
  }
  writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: now.toISOString() }));
  return previous;
}

/** Called on a clean quit (and before a deliberate relaunch). */
export function endSession(dataDir: string): void {
  rmSync(path.join(dataDir, MARKER), { force: true });
}

/** Appends an error to logs/crash.log (local only; nothing is sent anywhere). */
export function logCrash(logDir: string, kind: string, error: unknown, now = new Date()): void {
  try {
    mkdirSync(logDir, { recursive: true });
    const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : typeof error === 'string' ? error : JSON.stringify(error);
    appendFileSync(path.join(logDir, 'crash.log'), `[${now.toISOString()}] ${kind}: ${detail}\n`);
  } catch {
    // logging must never throw
  }
}
