import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HubStorage, VerifiedPart } from './storage-s3';

function storageRoot(): string {
  const base =
    process.env.LOCAL_STORAGE_DIR?.trim() ||
    path.join(os.tmpdir(), 'viet-bac-page-hub-storage');
  const resolved = path.resolve(base);
  mkdirSync(resolved, { recursive: true });
  return resolved;
}

function confine(baseDir: string, relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..' || !/^[a-zA-Z0-9._-]+$/.test(p))) {
    throw new Error('Invalid storage key');
  }
  const target = path.resolve(baseDir, ...parts);
  if (!target.startsWith(baseDir + path.sep)) {
    throw new Error('Storage key escapes base directory');
  }
  return target;
}

async function toBytes(value: ArrayBuffer | ArrayBufferView | string): Promise<Uint8Array> {
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(value);
}

export function createLocalStorage(): HubStorage {
  const root = storageRoot();
  const objectsDir = path.join(root, 'objects');
  const multipartDir = path.join(root, 'multipart');
  mkdirSync(objectsDir, { recursive: true });
  mkdirSync(multipartDir, { recursive: true });

  const metaPathFor = (objPath: string) => `${objPath}.meta.json`;
  const readMeta = (objPath: string): { contentType?: string } | undefined => {
    const mp = metaPathFor(objPath);
    if (!existsSync(mp)) return undefined;
    try {
      return JSON.parse(readFileSync(mp, 'utf8'));
    } catch {
      return undefined;
    }
  };

  return {
    supportsDirectUpload: false,

    async get(key, options) {
      const target = confine(objectsDir, key);
      if (!existsSync(target)) return null;
      const raw = new Uint8Array(readFileSync(target));
      let slice = raw;
      if (options?.range) {
        const offset = Math.max(0, options.range.offset ?? 0);
        const length = options.range.length ?? raw.byteLength - offset;
        slice = raw.slice(offset, offset + length);
      }
      const copy = new Uint8Array(slice);
      return {
        size: copy.byteLength,
        httpMetadata: readMeta(target),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer;
        },
      };
    },

    async head(key) {
      const target = confine(objectsDir, key);
      if (!existsSync(target)) return null;
      return { size: statSync(target).size, httpMetadata: readMeta(target) };
    },

    async put(key, value, options) {
      const target = confine(objectsDir, key);
      mkdirSync(path.dirname(target), { recursive: true });
      const bytes = await toBytes(value);
      writeFileSync(target, bytes);
      if (options?.httpMetadata?.contentType) {
        writeFileSync(metaPathFor(target), JSON.stringify(options.httpMetadata));
      }
      return { key, size: bytes.byteLength };
    },

    async delete(keys) {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
      for (const key of list) {
        const target = confine(objectsDir, key);
        rmSync(target, { force: true });
        rmSync(metaPathFor(target), { force: true });
      }
    },

    async createMultipartUpload(key, options) {
      confine(objectsDir, key);
      const uploadId = crypto.randomUUID();
      const sessionDir = confine(multipartDir, uploadId);
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(
        path.join(sessionDir, 'session.json'),
        JSON.stringify({ key, httpMetadata: options?.httpMetadata || {} })
      );
      return { uploadId };
    },

    resumeMultipartUpload(key, uploadId) {
      const sessionDir = confine(multipartDir, uploadId);
      return {
        async uploadPart(partNumber, value) {
          if (!existsSync(sessionDir)) throw new Error('Multipart upload session not found.');
          const session = JSON.parse(readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
          if (session.key !== key) throw new Error('Multipart key mismatch.');
          const bytes = await toBytes(value);
          const partPath = confine(sessionDir, `part-${partNumber}`);
          writeFileSync(partPath, bytes);
          return { etag: `${partNumber}-${bytes.byteLength}` };
        },
        async complete(parts) {
          if (!existsSync(sessionDir)) throw new Error('Multipart upload session not found.');
          const session = JSON.parse(readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
          if (session.key !== key) throw new Error('Multipart key mismatch.');
          const chunks: Uint8Array[] = [];
          let total = 0;
          for (const part of [...parts].sort((a, b) => a.partNumber - b.partNumber)) {
            const partPath = confine(sessionDir, `part-${part.partNumber}`);
            if (!existsSync(partPath)) throw new Error(`Missing part ${part.partNumber}`);
            const bytes = new Uint8Array(readFileSync(partPath));
            if (`${part.partNumber}-${bytes.byteLength}` !== part.etag) {
              throw new Error(`ETag mismatch on part ${part.partNumber}`);
            }
            chunks.push(bytes);
            total += bytes.byteLength;
          }
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
          const target = confine(objectsDir, key);
          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, merged);
          if (session.httpMetadata?.contentType) {
            writeFileSync(metaPathFor(target), JSON.stringify(session.httpMetadata));
          }
          rmSync(sessionDir, { recursive: true, force: true });
          return { key, size: merged.byteLength };
        },
        async abort() {
          rmSync(sessionDir, { recursive: true, force: true });
        },
      };
    },

    async listParts(key, uploadId): Promise<VerifiedPart[]> {
      const sessionDir = confine(multipartDir, uploadId);
      if (!existsSync(sessionDir)) return [];
      const session = JSON.parse(readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
      if (session.key !== key) return [];
      const files = readdirSync(sessionDir).filter((f) => /^part-\d+$/.test(f));
      const parts: VerifiedPart[] = files.map((file) => {
        const partNumber = Number(file.slice(5));
        const size = statSync(path.join(sessionDir, file)).size;
        return { partNumber, etag: `${partNumber}-${size}`, size };
      });
      parts.sort((a, b) => a.partNumber - b.partNumber);
      return parts;
    },

    async presignPut() {
      return null;
    },

    async presignUploadPart() {
      return null;
    },
  };
}
