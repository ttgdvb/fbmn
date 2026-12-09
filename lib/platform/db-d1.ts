import { getD1Config } from './config';
import { HubError } from '../meta.mjs';

type SqliteParam = string | number | null;
type D1QueryStatement = { sql: string; params: SqliteParam[] };
type D1ApiResultItem = {
  success?: boolean;
  results?: Record<string, unknown>[];
  meta?: Record<string, unknown>;
  error?: string;
};
type D1ApiResponse = {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: D1ApiResultItem[];
};

interface InternalStatement extends D1PreparedStatement {
  _sql: string;
  _params: SqliteParam[];
}

function normalizeParam(value: unknown): SqliteParam {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') return value;
  return String(value);
}

async function callD1(
  payload: { sql: string; params: SqliteParam[] } | { batch: D1QueryStatement[] }
): Promise<D1ApiResultItem[]> {
  const { accountId, databaseId, apiToken } = getD1Config();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId
  )}/d1/database/${encodeURIComponent(databaseId)}/query`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HubError('Không kết nối được tới dịch vụ cơ sở dữ liệu.', 503);
  }

  let data: D1ApiResponse;
  try {
    data = (await response.json()) as D1ApiResponse;
  } catch {
    throw new HubError('Phản hồi từ cơ sở dữ liệu chưa hợp lệ.', 502);
  }

  if (!response.ok || !data?.success || !Array.isArray(data.result)) {
    const firstMsg = data?.errors?.[0]?.message || 'D1 query failed';
    if (response.status === 401 || response.status === 403) {
      throw new HubError('Thông tin xác thực cơ sở dữ liệu không hợp lệ.', 503);
    }
    throw new Error(`D1_QUERY_ERROR: ${firstMsg}`);
  }

  for (const item of data.result) {
    if (item.success === false) {
      throw new Error(`D1_STATEMENT_ERROR: ${item.error || 'Statement failed'}`);
    }
  }

  return data.result;
}

export function createD1RestDatabase(): D1Database {
  const db: D1Database = {
    prepare(sql: string): D1PreparedStatement {
      const stmt: InternalStatement = {
        _sql: sql,
        _params: [],
        bind(...values: unknown[]) {
          stmt._params = values.map(normalizeParam);
          return stmt;
        },
        async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
          const [item] = await callD1({ sql: stmt._sql, params: stmt._params });
          const row = item?.results?.[0];
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        async all<T = Record<string, unknown>>() {
          const [item] = await callD1({ sql: stmt._sql, params: stmt._params });
          return {
            results: (item?.results || []) as T[],
            success: true,
            meta: item?.meta || {},
          };
        },
        async run<T = Record<string, unknown>>() {
          const [item] = await callD1({ sql: stmt._sql, params: stmt._params });
          return {
            results: (item?.results || []) as T[],
            success: true,
            meta: item?.meta || {},
          };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]> {
      if (!statements.length) return [];
      const batch = statements.map((s) => {
        const internal = s as InternalStatement;
        return { sql: internal._sql, params: internal._params };
      });
      const items = await callD1({ batch });
      return items.map((item) => ({
        results: item.results || [],
        success: item.success ?? true,
        meta: item.meta || {},
      })) as T[];
    },
  };

  return db;
}
