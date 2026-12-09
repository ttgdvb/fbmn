import { HubError } from '../meta.mjs';

export type DbDriver = 'd1' | 'sqlite';
export type StorageDriver = 's3' | 'local';

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
}

export function getDbDriver(): DbDriver {
  const explicit = process.env.DB_DRIVER?.trim().toLowerCase();
  if (explicit === 'd1' || explicit === 'sqlite') return explicit;
  if (explicit) {
    throw new HubError(`DB_DRIVER "${explicit}" chưa được hỗ trợ.`, 503);
  }
  if (
    process.env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
    process.env.CLOUDFLARE_D1_DATABASE_ID?.trim() &&
    process.env.CLOUDFLARE_API_TOKEN?.trim()
  ) {
    return 'd1';
  }
  if (process.env.SQLITE_DB_PATH?.trim() || !isProductionRuntime()) {
    return 'sqlite';
  }
  throw new HubError(
    'Cơ sở dữ liệu chưa được cấu hình. Cần đặt CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID và CLOUDFLARE_API_TOKEN (hoặc DB_DRIVER=sqlite với SQLITE_DB_PATH).',
    503
  );
}

export function getD1Config() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
  const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID?.trim() || '';
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim() || '';
  if (!accountId || !databaseId || !apiToken) {
    throw new HubError(
      'Thiếu cấu hình Cloudflare D1 API (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, CLOUDFLARE_API_TOKEN).',
      503
    );
  }
  return { accountId, databaseId, apiToken };
}

export function getStorageDriver(): StorageDriver {
  const explicit = process.env.STORAGE_DRIVER?.trim().toLowerCase();
  if (explicit === 'r2' || explicit === 's3') return 's3';
  if (explicit === 'local') return 'local';
  if (explicit) {
    throw new HubError(`STORAGE_DRIVER "${explicit}" chưa được hỗ trợ.`, 503);
  }
  const hasS3 =
    (process.env.S3_BUCKET?.trim() || process.env.R2_BUCKET?.trim()) &&
    (process.env.S3_ACCESS_KEY_ID?.trim() || process.env.R2_ACCESS_KEY_ID?.trim()) &&
    (process.env.S3_SECRET_ACCESS_KEY?.trim() || process.env.R2_SECRET_ACCESS_KEY?.trim()) &&
    (process.env.S3_ENDPOINT?.trim() ||
      process.env.R2_ENDPOINT?.trim() ||
      process.env.CLOUDFLARE_ACCOUNT_ID?.trim());
  if (hasS3) return 's3';
  if (process.env.LOCAL_STORAGE_DIR?.trim() || !isProductionRuntime()) {
    return 'local';
  }
  throw new HubError(
    'Kho tệp chưa được cấu hình. Cần đặt R2/S3 endpoint, bucket và khóa truy cập (hoặc STORAGE_DRIVER=local).',
    503
  );
}

export function getS3Config() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
  const endpoint =
    process.env.S3_ENDPOINT?.trim() ||
    process.env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const bucket = process.env.S3_BUCKET?.trim() || process.env.R2_BUCKET?.trim() || '';
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID?.trim() || process.env.R2_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY?.trim() || process.env.R2_SECRET_ACCESS_KEY?.trim() || '';
  const region = process.env.S3_REGION?.trim() || process.env.R2_REGION?.trim() || 'auto';
  const forcePathStyle =
    (process.env.S3_FORCE_PATH_STYLE?.trim().toLowerCase() ?? 'true') !== 'false';

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new HubError(
      'Thiếu cấu hình kho tệp S3/R2 (R2_ENDPOINT/S3_ENDPOINT, R2_BUCKET/S3_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).',
      503
    );
  }
  return { endpoint, bucket, accessKeyId, secretAccessKey, region, forcePathStyle };
}

export function getBootstrapSecret(): string {
  return process.env.OWNER_BOOTSTRAP_SECRET?.trim() || '';
}

export function getRuntimeConfig() {
  return {
    HUB_ENCRYPTION_KEY: process.env.HUB_ENCRYPTION_KEY || '',
    APP_ORIGIN: process.env.APP_ORIGIN || '',
    META_APP_ID: process.env.META_APP_ID || '',
    META_APP_SECRET: process.env.META_APP_SECRET || '',
    META_GRAPH_VERSION: process.env.META_GRAPH_VERSION || '',
    META_CONFIG_ID: process.env.META_CONFIG_ID || '',
  };
}
