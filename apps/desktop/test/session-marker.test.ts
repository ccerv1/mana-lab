import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { beginSession, endSession, logCrash } from '../src/main/session-marker.js';

describe('session marker', () => {
  it('detects a session that did not quit cleanly', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manalab-session-'));
    expect(beginSession(dir, new Date('2026-01-01T10:00:00Z'))).toEqual({ unclean: false, startedAt: null });
    // No endSession: the app crashed.
    expect(beginSession(dir, new Date('2026-01-02T10:00:00Z'))).toEqual({ unclean: true, startedAt: '2026-01-01T10:00:00.000Z' });
    endSession(dir);
    expect(beginSession(dir).unclean).toBe(false);
  });

  it('appends crashes to a local log', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manalab-crash-'));
    logCrash(dir, 'renderer', 'crashed (exit code 5)', new Date('2026-01-01T00:00:00Z'));
    logCrash(dir, 'main', new Error('boom'));
    const text = readFileSync(path.join(dir, 'crash.log'), 'utf8');
    expect(text).toMatch(/^\[2026-01-01T00:00:00.000Z\] renderer: crashed \(exit code 5\)\n\[.*\] main: boom\n/);
  });
});
