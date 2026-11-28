import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openStore } from '@mana-lab/database';
import { parsePlainList } from '@mana-lab/domain';
import { backupDatabase, inspectBackup, restoreDatabase } from '../src/main/backup.js';

describe('database backup and restore', () => {
  it('copies a consistent database, checks it, and swaps it in keeping the old one', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manalab-backup-'));
    const live = path.join(dir, 'database', 'mana-lab.sqlite');
    const store = openStore(live);
    store.decks.create(parsePlainList('4 Counterspell\n56 Island', 'Blue'));
    const backup = path.join(dir, 'backups', "Mana Lab's backup.sqlite");
    expect(backupDatabase(store, backup).sizeBytes).toBeGreaterThan(0);
    store.decks.create(parsePlainList('4 Lightning Bolt\n56 Mountain', 'Red'));

    const info = inspectBackup(backup);
    expect(info).toMatchObject({ ok: true, counts: { decks: 1, versions: 1, experiments: 0 } });
    expect(info.schemaVersion).toBeGreaterThanOrEqual(5);

    store.db.close();
    const kept = path.join(dir, 'database', 'before-restore.sqlite');
    restoreDatabase(live, backup, kept);
    expect(existsSync(kept)).toBe(true);
    const restored = openStore(live);
    expect(restored.decks.list().map((d) => d.name)).toEqual(['Blue']);
    restored.db.close();
    const old = openStore(kept);
    expect(old.decks.list().map((d) => d.name).sort()).toEqual(['Blue', 'Red']);
    old.db.close();
  });

  it('refuses files that are not Mana Lab databases', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manalab-backup-bad-'));
    const junk = path.join(dir, 'junk.sqlite');
    writeFileSync(junk, 'definitely not sqlite');
    expect(inspectBackup(junk).ok).toBe(false);
    expect(inspectBackup(path.join(dir, 'missing.sqlite')).problems).toEqual(['The file does not exist.']);
    const live = path.join(dir, 'live.sqlite');
    openStore(live).db.close();
    expect(() => restoreDatabase(live, junk, path.join(dir, 'keep.sqlite'))).toThrow();
    expect(existsSync(path.join(dir, 'keep.sqlite'))).toBe(false); // nothing moved on a refused restore
  });
});
