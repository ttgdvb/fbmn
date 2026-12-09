import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getS3Config } from './config';

export type VerifiedPart = { partNumber: number; etag: string; size: number };

export interface HubStorage extends R2Bucket {
  readonly supportsDirectUpload: boolean;
  listParts(key: string, uploadId: string): Promise<VerifiedPart[]>;
  presignPut(
    key: string,
    options: { contentType: string; contentLength: number; expiresInSeconds?: number }
  ): Promise<string | null>;
  presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    options: { contentLength: number; expiresInSeconds?: number }
  ): Promise<string | null>;
}

async function toUint8Array(value: ArrayBuffer | ArrayBufferView | string): Promise<Uint8Array> {
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(value);
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e.name === 'NoSuchKey' ||
    e.name === 'NotFound' ||
    e.$metadata?.httpStatusCode === 404
  );
}

async function streamToBytes(body: unknown): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  const candidate = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    getReader?: () => ReadableStreamDefaultReader<Uint8Array>;
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
  };
  if (typeof candidate.transformToByteArray === 'function') {
    return candidate.transformToByteArray();
  }
  if (typeof candidate.getReader === 'function') {
    const reader = candidate.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of candidate as AsyncIterable<Uint8Array>) {
    const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    chunks.push(u8);
    total += u8.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

export function createS3Storage(): HubStorage {
  const cfg = getS3Config();
  const client = new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });

  const storage: HubStorage = {
    supportsDirectUpload: true,

    async get(key, options) {
      let range: string | undefined;
      if (options?.range) {
        const offset = Math.max(0, options.range.offset ?? 0);
        if (options.range.length !== undefined) {
          range = `bytes=${offset}-${offset + options.range.length - 1}`;
        } else {
          range = `bytes=${offset}-`;
        }
      }
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: cfg.bucket,
            Key: key,
            ...(range ? { Range: range } : {}),
          })
        );
        const bytes = await streamToBytes(res.Body);
        return {
          size: res.ContentLength ?? bytes.byteLength,
          httpMetadata: res.ContentType ? { contentType: res.ContentType } : undefined,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
          async arrayBuffer() {
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          },
        };
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },

    async head(key) {
      try {
        const res = await client.send(
          new HeadObjectCommand({ Bucket: cfg.bucket, Key: key })
        );
        return {
          size: res.ContentLength ?? 0,
          httpMetadata: res.ContentType ? { contentType: res.ContentType } : undefined,
        };
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },

    async put(key, value, options) {
      const body = await toUint8Array(value);
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: body,
          ContentLength: body.byteLength,
          ...(options?.httpMetadata?.contentType
            ? { ContentType: options.httpMetadata.contentType }
            : {}),
          ...(options?.customMetadata ? { Metadata: options.customMetadata } : {}),
        })
      );
      return { key, size: body.byteLength };
    },

    async delete(keys) {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
      if (!list.length) return;
      if (list.length === 1) {
        await client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: list[0] }));
        return;
      }
      for (let i = 0; i < list.length; i += 1000) {
        const batch = list.slice(i, i + 1000);
        await client.send(
          new DeleteObjectsCommand({
            Bucket: cfg.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          })
        );
      }
    },

    async createMultipartUpload(key, options) {
      const res = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: cfg.bucket,
          Key: key,
          ...(options?.httpMetadata?.contentType
            ? { ContentType: options.httpMetadata.contentType }
            : {}),
          ...(options?.customMetadata ? { Metadata: options.customMetadata } : {}),
        })
      );
      if (!res.UploadId) {
        throw new Error('Failed to create S3 multipart upload');
      }
      return { uploadId: res.UploadId };
    },

    resumeMultipartUpload(key, uploadId) {
      return {
        async uploadPart(partNumber, value) {
          const body = await toUint8Array(value);
          const res = await client.send(
            new UploadPartCommand({
              Bucket: cfg.bucket,
              Key: key,
              UploadId: uploadId,
              PartNumber: partNumber,
              Body: body,
              ContentLength: body.byteLength,
            })
          );
          if (!res.ETag) throw new Error('S3 uploadPart missing ETag');
          return { etag: res.ETag };
        },
        async complete(parts) {
          const sorted = [...parts]
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));
          return client.send(
            new CompleteMultipartUploadCommand({
              Bucket: cfg.bucket,
              Key: key,
              UploadId: uploadId,
              MultipartUpload: { Parts: sorted },
            })
          );
        },
        async abort() {
          await client.send(
            new AbortMultipartUploadCommand({
              Bucket: cfg.bucket,
              Key: key,
              UploadId: uploadId,
            })
          );
        },
      };
    },

    async listParts(key, uploadId) {
      const parts: VerifiedPart[] = [];
      let marker: string | undefined;
      while (true) {
        const res = await client.send(
          new ListPartsCommand({
            Bucket: cfg.bucket,
            Key: key,
            UploadId: uploadId,
            ...(marker ? { PartNumberMarker: marker } : {}),
          })
        );
        for (const p of res.Parts || []) {
          if (p.PartNumber && p.ETag && typeof p.Size === 'number') {
            parts.push({ partNumber: p.PartNumber, etag: p.ETag, size: p.Size });
          }
        }
        if (!res.IsTruncated || !res.NextPartNumberMarker) break;
        marker = res.NextPartNumberMarker;
      }
      parts.sort((a, b) => a.partNumber - b.partNumber);
      return parts;
    },

    async presignPut(key, { contentType, expiresInSeconds = 300 }) {
      const cmd = new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
        ContentType: contentType,
      });
      return getSignedUrl(client, cmd, {
        expiresIn: expiresInSeconds,
      });
    },

    async presignUploadPart(key, uploadId, partNumber, { expiresInSeconds = 300 }) {
      const cmd = new UploadPartCommand({
        Bucket: cfg.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      });
      return getSignedUrl(client, cmd, {
        expiresIn: expiresInSeconds,
      });
    },
  };

  return storage;
}
