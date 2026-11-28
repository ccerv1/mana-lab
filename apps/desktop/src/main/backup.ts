import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Store } from '@mana-lab/database';

/**
 * Database backup and restore (spec Phase 6). A backup is a consistent single-file copy made with
 * SQLite's VACUUM INTO while the app runs; a restore checks the file, keeps the current database
 * next to it, and swaps the files while no connection is open (the app then restarts).
 */

export interface BackupInfo {
  ok: boolean;
  /** Schema version of the backup (migrations run on the next start when it is older). */
  schemaVersion: number;
  counts: { decks: number; versions: number; experiments: number; games: number; collectionEntries: number };
  sizeBytes: number;
  problems: string[];
}

/** Writes a consistent copy of the open database to `target` (overwriting it). */
export function backupDatabase(store: Store, target: string): { sizeBytes: number } {
  mkdirSync(path.dirname(target), { recursive: true });
  if (existsSync(target)) rmSync(target);
  // VACUUM INTO takes a string literal; quote it for SQL.
  store.db.raw.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  return { sizeBytes: statSync(target).size };
}

/** Opens a candidate backup read-only and checks that it is a Mana Lab database this version can use. */
export function inspectBackup(file: string): BackupInfo {
  const empty = { decks: 0, versions: 0, experiments: 0, games: 0, collectionEntries: 0 };
  const problems: string[] = [];
  if (!existsSync(file)) return { ok: false, schemaVersion: 0, counts: empty, sizeBytes: 0, problems: ['The file does not exist.'] };
  const sizeBytes = statSync(file).size;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const integrity = (db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined)?.quick_check;
    if (integrity !== 'ok') problems.push(`SQLite reports damage: ${integrity ?? 'unknown'}`);
    const schemaVersion = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    const latest = MIGRATIONS.at(-1)?.version ?? 0;
    if (schemaVersion < 1) problems.push('This is not a Mana Lab database.');
    if (schemaVersion > latest) problems.push(`The backup comes from a newer Mana Lab (schema ${schemaVersion}; this version knows ${latest}).`);
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name));
    for (const t of ['decks', 'deck_versions', 'experiments', 'simulation_results']) if (!tables.has(t)) problems.push(`Table ${t} is missing.`);
    const count = (t: string) => (tables.has(t) ? ((db!.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n ?? 0) : 0);
    const counts = {
      // Optimizer candidate decks (schema 5+) are not the user's decks.
      decks: tables.has('decks') && hasColumn(db, 'decks', 'kind') ? (db.prepare("SELECT COUNT(*) AS n FROM decks WHERE kind = 'user'").get() as { n: number }).n : count('decks'),
      versions: count('deck_versions'),
      experiments: count('experiments'),
      games: count('games'),
      collectionEntries: count('collection_entries'),
    };
    return { ok: problems.length === 0, schemaVersion, counts, sizeBytes, problems };
  } catch (e) {
    return { ok: false, schemaVersion: 0, counts: empty, sizeBytes, problems: [`Not a readable SQLite database: ${(e as Error).message}`] };
  } finally {
    db?.close();
  }
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
}

/**
 * Replaces the database file with a backup. Call only with every connection to `databaseFile`
 * closed. The current database (with its WAL files) is moved to `keepAs` first, so a restore can
 * itself be undone.
 */
export function restoreDatabase(databaseFile: string, backupFile: string, keepAs: string): void {
  const info = inspectBackup(backupFile);
  if (!info.ok) throw new Error(info.problems.join(' '));
  mkdirSync(path.dirname(keepAs), { recursive: true });
  if (existsSync(databaseFile)) renameSync(databaseFile, keepAs);
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(databaseFile + suffix)) renameSync(databaseFile + suffix, keepAs + suffix);
  }
  copyFileSync(backupFile, databaseFile);
}
