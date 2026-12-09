import { getDbDriver } from './config';
import { createD1RestDatabase } from './db-d1';
import { createSqliteDatabase } from './db-sqlite';

const globalDb = globalThis as typeof globalThis & {
  __hubDbDrivers?: Map<string, D1Database>;
};

export function getDatabase(): D1Database {
  const driver = getDbDriver();
  const cache = (globalDb.__hubDbDrivers ??= new Map<string, D1Database>());
  const cached = cache.get(driver);
  if (cached) return cached;

  const instance = driver === 'd1' ? createD1RestDatabase() : createSqliteDatabase();
  cache.set(driver, instance);
  return instance;
}
