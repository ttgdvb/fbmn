import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type SqliteValue = string | number | bigint | Uint8Array | null;
type SqliteStatementSync = {
  get: (...args: SqliteValue[]) => Record<string, unknown> | undefined;
  all: (...args: SqliteValue[]) => Record<string, unknown>[];
  run: (...args: SqliteValue[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
};
type SqliteDatabaseSync = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementSync;
};

interface InternalStatement extends D1PreparedStatement {
  _execRun(): { results: unknown[]; success: boolean; meta: Record<string, unknown> };
}

const globalSqlite = globalThis as typeof globalThis & {
  __hubSqliteMap?: Map<string, SqliteDatabaseSync>;
};

function normalizeBind(value: unknown): SqliteValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return String(value);
}

function openSqlite(): SqliteDatabaseSync {
  const dbPath =
    process.env.SQLITE_DB_PATH?.trim() || path.join(os.tmpdir(), 'viet-bac-page-hub.sqlite');
  const pool = (globalSqlite.__hubSqliteMap ??= new Map<string, SqliteDatabaseSync>());
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const sqliteModule = (process as NodeJS.Process & {
    getBuiltinModule?: (id: string) => { DatabaseSync: new (location: string) => SqliteDatabaseSync };
  }).getBuiltinModule?.('node:sqlite');
  if (!sqliteModule) {
    throw new Error('node:sqlite builtin module is unavailable in this Node.js runtime.');
  }
  const { DatabaseSync } = sqliteModule;
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('CREATE TABLE IF NOT EXISTS _hub_migrations (name TEXT PRIMARY KEY);');

  const migrationsDir = path.join(process.cwd(), 'drizzle');
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const checkStmt = sqlite.prepare('SELECT 1 AS applied FROM _hub_migrations WHERE name = ?');
  const markStmt = sqlite.prepare('INSERT INTO _hub_migrations (name) VALUES (?)');

  for (const file of files) {
    if (checkStmt.get(file)) continue;
    const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
    sqlite.exec('BEGIN');
    try {
      sqlite.exec(sql);
      markStmt.run(file);
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  pool.set(dbPath, sqlite);
  return sqlite;
}

export function createSqliteDatabase(): D1Database {
  return {
    prepare(sql: string): D1PreparedStatement {
      let boundArgs: SqliteValue[] = [];
      const stmt: InternalStatement = {
        bind(...values: unknown[]) {
          boundArgs = values.map(normalizeBind);
          return stmt;
        },
        async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
          const sqlite = openSqlite();
          const row = sqlite.prepare(sql).get(...boundArgs);
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        async all<T = Record<string, unknown>>() {
          const sqlite = openSqlite();
          const results = sqlite.prepare(sql).all(...boundArgs) as T[];
          return { results, success: true, meta: {} };
        },
        async run<T = Record<string, unknown>>() {
          const res = stmt._execRun();
          return res as { results: T[]; success: boolean; meta: Record<string, unknown> };
        },
        _execRun() {
          const sqlite = openSqlite();
          const info = sqlite.prepare(sql).run(...boundArgs);
          return {
            results: [],
            success: true,
            meta: {
              changes: Number(info.changes),
              last_row_id: Number(info.lastInsertRowid),
            },
          };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]> {
      if (!statements.length) return [];
      const sqlite = openSqlite();
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((s) => (s as InternalStatement)._execRun() as T);
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
