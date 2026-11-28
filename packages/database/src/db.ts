import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.js';

export type Params = Record<string, SQLInputValue | undefined | boolean>;

function bind(params?: Params): Record<string, SQLInputValue> {
  const out: Record<string, SQLInputValue> = {};
  if (!params) return out;
  for (const [k, v] of Object.entries(params)) {
    out[k] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return out;
}

/**
 * Thin wrapper over Node's built-in synchronous SQLite (`node:sqlite`).
 *
 * The Electron main process owns the database (spec 9). Foreign keys are enforced, file databases
 * use WAL, and the schema is migrated forward on open using `PRAGMA user_version`.
 */
export class Database {
  readonly raw: DatabaseSync;
  private depth = 0;
  private readonly statements = new Map<string, StatementSync>();

  private constructor(readonly file: string) {
    if (file !== ':memory:') {
      mkdirSync(path.dirname(file), { recursive: true });
    }
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA foreign_keys = ON');
    this.raw.exec('PRAGMA busy_timeout = 5000');
    if (file !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL');
      this.raw.exec('PRAGMA synchronous = NORMAL');
    }
  }

  static open(file: string): Database {
    const db = new Database(file);
    db.migrate();
    return db;
  }

  get schemaVersion(): number {
    const row = this.raw.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
    return row?.user_version ?? 0;
  }

  migrate(): void {
    const current = this.schemaVersion;
    for (const m of MIGRATIONS) {
      if (m.version <= current) continue;
      this.transaction(() => {
        this.raw.exec(m.sql);
        this.raw.exec(`PRAGMA user_version = ${m.version}`);
      });
    }
  }

  /** Prepared statements are cached per SQL text (bulk imports run the same statement 100k times). */
  private stmt(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  run(sql: string, params?: Params): { changes: number } {
    const r = this.stmt(sql).run(bind(params));
    return { changes: Number(r.changes) };
  }

  get<T>(sql: string, params?: Params): T | undefined {
    return this.stmt(sql).get(bind(params)) as T | undefined;
  }

  all<T>(sql: string, params?: Params): T[] {
    return this.stmt(sql).all(bind(params)) as T[];
  }

  /** Runs fn atomically. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  close(): void {
    if (this.raw.isOpen) this.raw.close();
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
