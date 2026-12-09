import { HubError } from '../meta.mjs';
import { canSignStorageUrls, getFirebaseBucket } from './admin';

export interface StoredMediaObject {
  size: number;
  contentType?: string;
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface MediaStorage {
  readonly supportsDirectUpload: boolean;
  get(
    key: string,
    options?: { range?: { offset: number; length?: number } }
  ): Promise<StoredMediaObject | null>;
  head(key: string): Promise<{ size: number; contentType?: string } | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: { contentType?: string; metadata?: Record<string, string> }
  ): Promise<{ key: string; size: number }>;
  delete(keys: string | string[]): Promise<void>;
  presignPut(
    key: string,
    options: { contentType: string; contentLength: number; expiresInSeconds?: number }
  ): Promise<string | null>;
  createResumableUpload(
    key: string,
    options: { contentType: string; origin?: string; metadata?: Record<string, string> }
  ): Promise<string | null>;
  combineParts(sourceKeys: string[], destinationKey: string, contentType: string): Promise<void>;
}

export function assertValidStorageKey(key: string): string {
  if (
    typeof key !== 'string' ||
    !key ||
    key.length > 512 ||
    key.startsWith('/') ||
    key.includes('\\') ||
    key.includes('\0')
  ) {
    throw new HubError('Khóa lưu trữ tệp chưa hợp lệ.', 400);
  }
  const parts = key.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new HubError('Đường dẫn tệp lưu trữ chưa hợp lệ.', 400);
  }
  return key;
}

async function toBuffer(value: ArrayBuffer | ArrayBufferView | string): Promise<Buffer> {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return Buffer.from(value);
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: number | string; status?: number; message?: string };
  return (
    e.code === 404 ||
    e.code === 'ENOENT' ||
    e.status === 404 ||
    (typeof e.message === 'string' && e.message.includes('No such object'))
  );
}

export type BucketLike = ReturnType<typeof getFirebaseBucket>;

export function createFirebaseStorage(
  bucketProvider: () => BucketLike = getFirebaseBucket,
  signingEnabledProvider: () => boolean = canSignStorageUrls
): MediaStorage {
  return {
    get supportsDirectUpload() {
      return signingEnabledProvider();
    },

    async get(rawKey, options) {
      const key = assertValidStorageKey(rawKey);
      const file = bucketProvider().file(key);
      try {
        const [exists] = await file.exists();
        if (!exists) return null;
        const [metadata] = await file.getMetadata();
        const totalSize = Number(metadata.size || 0);
        const contentType =
          typeof metadata.contentType === 'string' ? metadata.contentType : undefined;

        let buffer: Buffer;
        if (options?.range) {
          const start = Math.max(0, options.range.offset ?? 0);
          if (start >= totalSize) {
            buffer = Buffer.alloc(0);
          } else {
            const end =
              options.range.length !== undefined
                ? Math.min(start + options.range.length - 1, totalSize - 1)
                : totalSize - 1;
            const [downloaded] = await file.download({ start, end });
            buffer = downloaded;
          }
        } else {
          const [downloaded] = await file.download();
          buffer = downloaded;
        }

        const bytes = new Uint8Array(
          buffer.buffer,
          buffer.byteOffset,
          buffer.byteLength
        );
        return {
          size: bytes.byteLength,
          contentType,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
          async arrayBuffer() {
            return bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength
            ) as ArrayBuffer;
          },
        };
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },

    async head(rawKey) {
      const key = assertValidStorageKey(rawKey);
      const file = bucketProvider().file(key);
      try {
        const [exists] = await file.exists();
        if (!exists) return null;
        const [metadata] = await file.getMetadata();
        return {
          size: Number(metadata.size || 0),
          contentType:
            typeof metadata.contentType === 'string' ? metadata.contentType : undefined,
        };
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },

    async put(rawKey, value, options) {
      const key = assertValidStorageKey(rawKey);
      const buf = await toBuffer(value);
      const file = bucketProvider().file(key);
      await file.save(buf, {
        resumable: false,
        metadata: {
          ...(options?.contentType ? { contentType: options.contentType } : {}),
          ...(options?.metadata ? { metadata: options.metadata } : {}),
        },
      });
      return { key, size: buf.byteLength };
    },

    async delete(keys) {
      const list = (Array.isArray(keys) ? keys : [keys])
        .filter(Boolean)
        .map((k) => assertValidStorageKey(k));
      if (!list.length) return;
      const bucket = bucketProvider();
      await Promise.all(
        list.map((key) => bucket.file(key).delete({ ignoreNotFound: true }))
      );
    },

    async presignPut(rawKey, { contentType, expiresInSeconds = 300 }) {
      if (!signingEnabledProvider()) return null;
      const key = assertValidStorageKey(rawKey);
      const file = bucketProvider().file(key);
      const [url] = await file.getSignedUrl({
        version: 'v4',
        action: 'write',
        expires: Date.now() + expiresInSeconds * 1000,
        contentType,
      });
      return url;
    },

    async createResumableUpload(rawKey, { contentType, origin, metadata }) {
      if (!signingEnabledProvider()) return null;
      const key = assertValidStorageKey(rawKey);
      const file = bucketProvider().file(key);
      const [uri] = await file.createResumableUpload({
        ...(origin ? { origin } : {}),
        metadata: {
          contentType,
          ...(metadata ? { metadata } : {}),
        },
      });
      return uri;
    },

    async combineParts(sourceKeys, destinationKey, contentType) {
      const cleanDest = assertValidStorageKey(destinationKey);
      const cleanSources = sourceKeys.map(assertValidStorageKey);
      if (!cleanSources.length) {
        throw new HubError('Không có phần video để ghép.', 400);
      }
      const bucket = bucketProvider();
      // GCS bucket.combine accepts up to 32 components per call; merge hierarchically if needed.
      let stage = cleanSources;
      const tempKeys: string[] = [];
      let round = 0;
      try {
        while (stage.length > 32) {
          round++;
          const nextStage: string[] = [];
          for (let i = 0; i < stage.length; i += 32) {
            const slice = stage.slice(i, i + 32);
            if (slice.length === 1) {
              nextStage.push(slice[0]);
              continue;
            }
            const midKey = `${cleanDest}.__merge_${round}_${i}`;
            tempKeys.push(midKey);
            await bucket.combine(
              slice.map((k) => bucket.file(k)),
              bucket.file(midKey)
            );
            nextStage.push(midKey);
          }
          stage = nextStage;
        }
        const destFile = bucket.file(cleanDest);
        if (stage.length === 1) {
          await bucket.file(stage[0]).copy(destFile);
        } else {
          await bucket.combine(
            stage.map((k) => bucket.file(k)),
            destFile
          );
        }
        await destFile.setMetadata({ contentType });
      } finally {
        const toClean = [...cleanSources, ...tempKeys];
        await Promise.all(
          toClean.map((k) => bucket.file(k).delete({ ignoreNotFound: true }).catch(() => {}))
        );
      }
    },
  };
}

let cachedStorage: MediaStorage | null = null;

export function getMediaStorage(): MediaStorage {
  if (!cachedStorage) {
    cachedStorage = createFirebaseStorage();
  }
  return cachedStorage;
}
