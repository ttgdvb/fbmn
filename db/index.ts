import { drizzle } from "drizzle-orm/sqlite-proxy";
import { getDatabase } from "../lib/platform/db";
import * as schema from "./schema";

export function getDb() {
  return drizzle(
    async (sql, params, method) => {
      const stmt = getDatabase().prepare(sql).bind(...params);
      if (method === "get") {
        const row = await stmt.first<Record<string, unknown>>();
        return { rows: row ? Object.values(row) : [] };
      }
      if (method === "run") {
        await stmt.run();
        return { rows: [] };
      }
      const res = await stmt.all<Record<string, unknown>>();
      return { rows: res.results.map((r) => Object.values(r)) };
    },
    { schema }
  );
}
