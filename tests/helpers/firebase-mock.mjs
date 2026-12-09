import http from 'node:http';
import crypto from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';

function clone(val) {
  return val === undefined ? undefined : structuredClone(val);
}

function isDocIdField(field) {
  if (field === FieldPath.documentId()) return true;
  if (field && typeof field === 'object') {
    const s = String(field);
    if (s.includes('documentId') || s === '[object FieldPath]') {
      const segs = field._internalPath?.segments || field.segments;
      if (!segs || segs.length === 0) return true;
    }
  }
  return false;
}

function getFieldValue(docId, data, field) {
  if (isDocIdField(field)) return docId;
  const parts = String(field).split('.');
  let cur = data;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function compareValues(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return b === undefined || b === null ? 0 : -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b ? 0 : a ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return String(a).localeCompare(String(b));
}

function matchesFilter(docId, data, filter) {
  const actual = getFieldValue(docId, data, filter.field);
  const target = filter.value;
  switch (filter.op) {
    case '==':
      return actual === target;
    case '!=':
      return actual !== target && actual !== undefined;
    case '<':
      return actual !== undefined && actual !== null && compareValues(actual, target) < 0;
    case '<=':
      return actual !== undefined && actual !== null && compareValues(actual, target) <= 0;
    case '>':
      return actual !== undefined && actual !== null && compareValues(actual, target) > 0;
    case '>=':
      return actual !== undefined && actual !== null && compareValues(actual, target) >= 0;
    case 'in':
      return Array.isArray(target) && target.includes(actual);
    case 'array-contains':
      return Array.isArray(actual) && actual.includes(target);
    default:
      throw new Error(`Unsupported mock Firestore operator: ${filter.op}`);
  }
}

function applySet(existing, data, options) {
  if (options?.merge && existing && typeof existing === 'object') {
    return { ...clone(existing), ...clone(data) };
  }
  return clone(data);
}

function applyUpdate(existing, patch) {
  const next = clone(existing);
  for (const [k, v] of Object.entries(patch)) {
    if (k.includes('.')) {
      const parts = k.split('.');
      let cur = next;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = clone(v);
    } else {
      next[k] = clone(v);
    }
  }
  return next;
}

export function createMockFirestore(initialCollections = {}) {
  const store = new Map();
  for (const [col, docs] of Object.entries(initialCollections)) {
    const colMap = new Map();
    for (const [id, data] of Object.entries(docs)) {
      colMap.set(id, clone(data));
    }
    store.set(col, colMap);
  }

  function ensureCollection(name) {
    let col = store.get(name);
    if (!col) {
      col = new Map();
      store.set(name, col);
    }
    return col;
  }

  function snapshotFor(collectionName, id, rawData) {
    const ref = makeDocRef(collectionName, id);
    const exists = rawData !== undefined;
    return {
      id,
      ref,
      exists,
      data() {
        return exists ? clone(rawData) : undefined;
      },
      get(field) {
        return exists ? getFieldValue(id, rawData, field) : undefined;
      },
    };
  }

  function makeDocRef(collectionName, id) {
    return {
      id,
      path: `${collectionName}/${id}`,
      collectionName,
      async get() {
        const col = store.get(collectionName);
        return snapshotFor(collectionName, id, col?.get(id));
      },
      async create(data) {
        const col = ensureCollection(collectionName);
        if (col.has(id)) {
          const err = new Error(`Document already exists: ${collectionName}/${id}`);
          err.code = 6;
          throw err;
        }
        col.set(id, clone(data));
      },
      async set(data, options) {
        const col = ensureCollection(collectionName);
        col.set(id, applySet(col.get(id), data, options));
      },
      async update(patch) {
        const col = ensureCollection(collectionName);
        if (!col.has(id)) {
          const err = new Error(`No document to update: ${collectionName}/${id}`);
          err.code = 5;
          throw err;
        }
        col.set(id, applyUpdate(col.get(id), patch));
      },
      async delete() {
        store.get(collectionName)?.delete(id);
      },
    };
  }

  function makeQuery(collectionName, filters = [], orders = [], afterCursor = null, limitCount = null) {
    const queryObj = {
      where(field, op, value) {
        return makeQuery(
          collectionName,
          [...filters, { field, op, value }],
          orders,
          afterCursor,
          limitCount
        );
      },
      orderBy(field, direction = 'asc') {
        return makeQuery(
          collectionName,
          filters,
          [...orders, { field, direction }],
          afterCursor,
          limitCount
        );
      },
      startAfter(...values) {
        return makeQuery(collectionName, filters, orders, values, limitCount);
      },
      limit(n) {
        return makeQuery(collectionName, filters, orders, afterCursor, n);
      },
      async get() {
        const col = store.get(collectionName);
        let entries = col ? [...col.entries()] : [];

        if (filters.length) {
          entries = entries.filter(([id, data]) =>
            filters.every((f) => matchesFilter(id, data, f))
          );
        }

        const effectiveOrders = orders.length
          ? orders
          : [{ field: FieldPath.documentId(), direction: 'asc' }];

        entries.sort(([idA, dataA], [idB, dataB]) => {
          for (const ord of effectiveOrders) {
            const cmp = compareValues(
              getFieldValue(idA, dataA, ord.field),
              getFieldValue(idB, dataB, ord.field)
            );
            if (cmp !== 0) return ord.direction === 'desc' ? -cmp : cmp;
          }
          return compareValues(idA, idB);
        });

        if (afterCursor && afterCursor.length) {
          const cursorVal = afterCursor[0];
          const primary = effectiveOrders[0];
          entries = entries.filter(([id, data]) => {
            const val = getFieldValue(id, data, primary.field);
            const cmp = compareValues(val, cursorVal);
            return primary.direction === 'desc' ? cmp < 0 : cmp > 0;
          });
        }

        if (typeof limitCount === 'number' && limitCount >= 0) {
          entries = entries.slice(0, limitCount);
        }

        const docs = entries.map(([id, data]) => snapshotFor(collectionName, id, data));
        return {
          docs,
          empty: docs.length === 0,
          size: docs.length,
          forEach(cb) {
            docs.forEach(cb);
          },
        };
      },
    };
    return queryObj;
  }

  function applyOps(ops) {
    // Pre-validate every create & update precondition before mutating anything
    const pendingState = new Map();
    for (const [colName, colMap] of store.entries()) {
      pendingState.set(colName, new Map(colMap));
    }

    for (const op of ops) {
      let col = pendingState.get(op.collectionName);
      if (!col) {
        col = new Map();
        pendingState.set(op.collectionName, col);
      }
      if (op.type === 'create') {
        if (col.has(op.id)) {
          const err = new Error(`Document already exists: ${op.collectionName}/${op.id}`);
          err.code = 6;
          throw err;
        }
        col.set(op.id, clone(op.data));
      } else if (op.type === 'set') {
        col.set(op.id, applySet(col.get(op.id), op.data, op.options));
      } else if (op.type === 'update') {
        if (!col.has(op.id)) {
          const err = new Error(`No document to update: ${op.collectionName}/${op.id}`);
          err.code = 5;
          throw err;
        }
        col.set(op.id, applyUpdate(col.get(op.id), op.data));
      } else if (op.type === 'delete') {
        col.delete(op.id);
      }
    }

    store.clear();
    for (const [k, v] of pendingState.entries()) {
      store.set(k, v);
    }
  }

  let txQueue = Promise.resolve();

  const db = {
    collection(name) {
      return {
        doc(id = crypto.randomUUID()) {
          return makeDocRef(name, id);
        },
        where(field, op, value) {
          return makeQuery(name).where(field, op, value);
        },
        orderBy(field, direction = 'asc') {
          return makeQuery(name).orderBy(field, direction);
        },
        limit(n) {
          return makeQuery(name).limit(n);
        },
        async get() {
          return makeQuery(name).get();
        },
      };
    },

    async getAll(...refs) {
      return Promise.all(refs.map((ref) => ref.get()));
    },

    batch() {
      const ops = [];
      return {
        create(ref, data) {
          ops.push({ type: 'create', collectionName: ref.collectionName, id: ref.id, data });
          return this;
        },
        set(ref, data, options) {
          ops.push({ type: 'set', collectionName: ref.collectionName, id: ref.id, data, options });
          return this;
        },
        update(ref, data) {
          ops.push({ type: 'update', collectionName: ref.collectionName, id: ref.id, data });
          return this;
        },
        delete(ref) {
          ops.push({ type: 'delete', collectionName: ref.collectionName, id: ref.id });
          return this;
        },
        async commit() {
          applyOps(ops);
        },
      };
    },

    runTransaction(fn) {
      const run = txQueue.then(async () => {
        const ops = [];
        let wrote = false;
        const tx = {
          async get(target) {
            if (wrote) {
              throw new Error('Firestore transactions require all reads to be executed before all writes.');
            }
            return target.get();
          },
          async getAll(...refs) {
            if (wrote) {
              throw new Error('Firestore transactions require all reads to be executed before all writes.');
            }
            return Promise.all(refs.map((r) => r.get()));
          },
          create(ref, data) {
            wrote = true;
            ops.push({ type: 'create', collectionName: ref.collectionName, id: ref.id, data });
            return this;
          },
          set(ref, data, options) {
            wrote = true;
            ops.push({ type: 'set', collectionName: ref.collectionName, id: ref.id, data, options });
            return this;
          },
          update(ref, data) {
            wrote = true;
            ops.push({ type: 'update', collectionName: ref.collectionName, id: ref.id, data });
            return this;
          },
          delete(ref) {
            wrote = true;
            ops.push({ type: 'delete', collectionName: ref.collectionName, id: ref.id });
            return this;
          },
        };
        const result = await fn(tx);
        applyOps(ops);
        return result;
      });
      txQueue = run.catch(() => {});
      return run;
    },

    settings() {},

    _dump(collectionName) {
      if (collectionName) {
        const col = store.get(collectionName);
        return col ? Object.fromEntries([...col.entries()].map(([k, v]) => [k, clone(v)])) : {};
      }
      const out = {};
      for (const [k, v] of store.entries()) {
        out[k] = Object.fromEntries([...v.entries()].map(([id, data]) => [id, clone(data)]));
      }
      return out;
    },

    _seed(collections) {
      for (const [colName, docs] of Object.entries(collections)) {
        const col = ensureCollection(colName);
        for (const [id, data] of Object.entries(docs)) {
          col.set(id, clone(data));
        }
      }
    },
  };

  return db;
}

export function createMockBucket(options = {}) {
  const objects = new Map();
  const resumableSessions = new Map();
  const getBaseUrl = () => options.baseUrl || 'https://storage.googleapis.com/mock-bucket';

  function makeNotFound(key) {
    const err = new Error(`No such object: ${key}`);
    err.code = 404;
    return err;
  }

  function fileHandle(key) {
    return {
      name: key,
      async exists() {
        return [objects.has(key)];
      },
      async getMetadata() {
        const obj = objects.get(key);
        if (!obj) throw makeNotFound(key);
        return [
          {
            size: String(obj.data.byteLength),
            contentType: obj.contentType,
            metadata: obj.metadata || {},
          },
        ];
      },
      async download(opts = {}) {
        const obj = objects.get(key);
        if (!obj) throw makeNotFound(key);
        const start = opts.start ?? 0;
        const end = opts.end ?? obj.data.byteLength - 1;
        if (start >= obj.data.byteLength || end < start) return [Buffer.alloc(0)];
        return [Buffer.from(obj.data.subarray(start, end + 1))];
      },
      async save(buf, opts = {}) {
        const data = Buffer.isBuffer(buf) ? Buffer.from(buf) : Buffer.from(buf);
        objects.set(key, {
          data,
          contentType: opts.metadata?.contentType,
          metadata: opts.metadata?.metadata ? { ...opts.metadata.metadata } : {},
        });
      },
      async delete(opts = {}) {
        if (!objects.has(key)) {
          if (opts.ignoreNotFound) return;
          throw makeNotFound(key);
        }
        objects.delete(key);
      },
      async copy(destFile) {
        const src = objects.get(key);
        if (!src) throw makeNotFound(key);
        objects.set(destFile.name, {
          data: Buffer.from(src.data),
          contentType: src.contentType,
          metadata: src.metadata ? { ...src.metadata } : {},
        });
      },
      async setMetadata(meta = {}) {
        const obj = objects.get(key);
        if (!obj) throw makeNotFound(key);
        if (meta.contentType !== undefined) obj.contentType = meta.contentType;
        if (meta.metadata !== undefined) obj.metadata = { ...obj.metadata, ...meta.metadata };
      },
      async getSignedUrl(opts = {}) {
        const exp = Math.floor((opts.expires || Date.now() + 300000) / 1000);
        const base = getBaseUrl();
        const sep = base.includes('googleapis.com') ? `/${encodeURIComponent(key)}` : `/signed-put/${encodeURIComponent(key)}`;
        return [
          `${base}${sep}?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Expires=${exp}&X-Goog-Signature=mock-sig&contentType=${encodeURIComponent(opts.contentType || '')}`,
        ];
      },
      async createResumableUpload(opts = {}) {
        const sessionId = crypto.randomUUID();
        resumableSessions.set(sessionId, {
          key,
          contentType: opts.metadata?.contentType,
          metadata: opts.metadata?.metadata || {},
          chunks: [],
          received: 0,
        });
        const base = getBaseUrl();
        return [`${base}/resumable/${sessionId}`];
      },
    };
  }

  return {
    file: fileHandle,
    async combine(sourceFiles, destFile) {
      if (sourceFiles.length > 32) {
        throw new Error('GCS compose accepts at most 32 source objects');
      }
      const buffers = [];
      let contentType;
      for (const sf of sourceFiles) {
        const obj = objects.get(sf.name);
        if (!obj) throw makeNotFound(sf.name);
        if (!contentType && obj.contentType) contentType = obj.contentType;
        buffers.push(obj.data);
      }
      objects.set(destFile.name, {
        data: Buffer.concat(buffers),
        contentType,
        metadata: {},
      });
    },
    _objects: objects,
    _resumableSessions: resumableSessions,
  };
}

export async function startTestControlServer(db, bucket) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks);

      if (req.method === 'POST' && url.pathname === '/__test/seed') {
        const body = JSON.parse(rawBody.toString('utf8'));
        db._seed(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/__test/inspect') {
        const col = url.searchParams.get('collection') || undefined;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(db._dump(col)));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/__test/object') {
        const key = url.searchParams.get('key') || '';
        const obj = bucket._objects.get(key);
        if (!obj) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': obj.contentType || 'application/octet-stream' });
        res.end(obj.data);
        return;
      }

      if (req.method === 'PUT' && url.pathname.startsWith('/signed-put/')) {
        const key = decodeURIComponent(url.pathname.slice('/signed-put/'.length));
        const contentType = req.headers['content-type'] || url.searchParams.get('contentType') || 'application/octet-stream';
        await bucket.file(key).save(rawBody, { metadata: { contentType } });
        res.writeHead(200);
        res.end();
        return;
      }

      if (req.method === 'PUT' && url.pathname.startsWith('/resumable/')) {
        const sessionId = decodeURIComponent(url.pathname.slice('/resumable/'.length));
        const session = bucket._resumableSessions.get(sessionId);
        if (!session) {
          res.writeHead(404);
          res.end('Unknown upload session');
          return;
        }
        const rangeHeader = req.headers['content-range'];
        if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes ')) {
          const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(rangeHeader);
          if (!match) {
            res.writeHead(400);
            res.end('Invalid Content-Range');
            return;
          }
          const start = Number(match[1]);
          const end = Number(match[2]);
          const total = Number(match[3]);
          if (start !== session.received || end - start + 1 !== rawBody.byteLength) {
            res.writeHead(400);
            res.end(`Unexpected chunk range ${start}-${end} vs ${session.received}`);
            return;
          }
          session.chunks.push(rawBody);
          session.received += rawBody.byteLength;
          if (session.received < total) {
            res.writeHead(308, { Range: `bytes=0-${end}` });
            res.end();
            return;
          }
          await bucket.file(session.key).save(Buffer.concat(session.chunks), {
            metadata: {
              contentType: session.contentType,
              metadata: session.metadata,
            },
          });
          bucket._resumableSessions.delete(sessionId);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ name: session.key, size: session.received }));
          return;
        }

        await bucket.file(session.key).save(rawBody, {
          metadata: {
            contentType: session.contentType,
            metadata: session.metadata,
          },
        });
        bucket._resumableSessions.delete(sessionId);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name: session.key, size: rawBody.byteLength }));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      res.writeHead(500);
      res.end(err instanceof Error ? err.message : 'Server error');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
