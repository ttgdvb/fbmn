import { COLLECTIONS } from './firebase/collections.mjs';
import { encrypt, decrypt } from './security.mjs';
import { HubError } from './meta.mjs';

export function bulkRepository(db, key, userId) {
  const stamp = () => new Date().toISOString();

  async function decode(row) {
    if (!row) return null;
    const media = Array.isArray(row.media)
      ? row.media
      : typeof row.media === 'string'
        ? JSON.parse(row.media)
        : [];
    return {
      ...row,
      payload: JSON.parse(await decrypt(row.payload, key)),
      media,
    };
  }

  return {
    async get(id) {
      const snap = await db.collection(COLLECTIONS.bulkPosts).doc(id).get();
      if (!snap.exists) return null;
      const row = snap.data();
      if (row.user_id !== userId) return null;
      return decode(row);
    },

    async list() {
      const snap = await db
        .collection(COLLECTIONS.bulkPosts)
        .where('user_id', '==', userId)
        .orderBy('created', 'desc')
        .limit(50)
        .get();
      const sorted = snap.docs
        .map((d) => d.data())
        .sort((a, b) => {
          const aDone = a.status === 'completed' || a.status === 'expired' ? 1 : 0;
          const bDone = b.status === 'completed' || b.status === 'expired' ? 1 : 0;
          if (aDone !== bDone) return aDone - bDone;
          return String(b.created).localeCompare(String(a.created));
        })
        .slice(0, 20);
      return Promise.all(sorted.map(decode));
    },

    async create(id, hash, payload, targets, media, expires) {
      const now = stamp();
      const encryptedPayload = await encrypt(JSON.stringify(payload), key);
      const batchRef = db.collection(COLLECTIONS.bulkPosts).doc(id);

      await db.runTransaction(async (tx) => {
        const existingSnap = await tx.get(batchRef);
        if (existingSnap.exists) {
          const existing = existingSnap.data();
          if (existing.user_id !== userId || existing.request_hash !== hash) {
            throw new HubError('Mã đợt đăng đã dùng cho nội dung khác.', 409);
          }
          return;
        }
        tx.create(batchRef, {
          id,
          user_id: userId,
          payload: encryptedPayload,
          request_hash: hash,
          media,
          status: media.length ? 'uploading' : 'ready',
          upload_lock: 0,
          expires,
          created: now,
          updated: now,
        });
        for (const page of targets) {
          const tid = crypto.randomUUID();
          tx.create(db.collection(COLLECTIONS.bulkTargets).doc(tid), {
            id: tid,
            batch_id: id,
            user_id: userId,
            page_id: page.id,
            page_name: page.name,
            action_id: crypto.randomUUID(),
            status: 'pending',
            result: null,
            error: null,
            attempts: 0,
            lease_expires: 0,
            updated: now,
          });
        }
      });

      return this.get(id);
    },

    async targets(batchId) {
      const snap = await db
        .collection(COLLECTIONS.bulkTargets)
        .where('batch_id', '==', batchId)
        .where('user_id', '==', userId)
        .orderBy('page_name', 'asc')
        .get();
      return snap.docs.map((d) => d.data());
    },

    async target(batchId, id) {
      const snap = await db.collection(COLLECTIONS.bulkTargets).doc(id).get();
      if (!snap.exists) return null;
      const row = snap.data();
      if (row.batch_id !== batchId || row.user_id !== userId) return null;
      return row;
    },

    async lockMedia(id) {
      const lease = crypto.getRandomValues(new Uint32Array(1))[0] + 1;
      const now = stamp();
      const staleCutoff = new Date(Date.now() - 120000).toISOString();
      const ref = db.collection(COLLECTIONS.bulkPosts).doc(id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const row = snap.data();
        if (row.user_id !== userId || row.status !== 'uploading') return null;
        if (Number(row.upload_lock || 0) !== 0 && String(row.updated || '') >= staleCutoff) {
          return null;
        }
        tx.update(ref, { upload_lock: lease, updated: now });
        return lease;
      });
    },

    async releaseMedia(id, lease) {
      const ref = db.collection(COLLECTIONS.bulkPosts).doc(id);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const row = snap.data();
        if (row.user_id === userId && Number(row.upload_lock || 0) === lease) {
          tx.update(ref, { upload_lock: 0 });
        }
      });
    },

    async saveMedia(id, media, status, lease, keepLocked = false) {
      const ref = db.collection(COLLECTIONS.bulkPosts).doc(id);
      const now = stamp();
      const saved = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const row = snap.data();
        if (row.user_id !== userId || Number(row.upload_lock || 0) !== lease) {
          return false;
        }
        tx.update(ref, {
          media,
          status,
          upload_lock: keepLocked ? lease : 0,
          updated: now,
        });
        return true;
      });
      if (!saved) {
        throw new HubError(
          'Tệp đang được xử lý ở màn khác. Làm mới trước khi tiếp tục.',
          409
        );
      }
    },

    async claimTarget(id, from) {
      const ref = db.collection(COLLECTIONS.bulkTargets).doc(id);
      const now = stamp();
      const leaseExpires = Date.now() + 10 * 60000;
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const row = snap.data();
        if (row.user_id !== userId || row.status !== from) return false;
        tx.update(ref, {
          status: 'processing',
          lease_expires: leaseExpires,
          updated: now,
        });
        return true;
      });
    },

    async finishTarget(id, status, result, error = '') {
      const ref = db.collection(COLLECTIONS.bulkTargets).doc(id);
      const now = stamp();
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const row = snap.data();
        if (row.user_id !== userId) return;
        tx.update(ref, {
          status,
          result: result ? JSON.stringify(result) : null,
          error,
          lease_expires: 0,
          updated: now,
        });
      });
    },

    async retry(id) {
      const ref = db.collection(COLLECTIONS.bulkTargets).doc(id);
      const now = stamp();
      const ok = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const row = snap.data();
        if (row.user_id !== userId || row.status !== 'failed') return false;
        tx.update(ref, {
          action_id: crypto.randomUUID(),
          status: 'pending',
          result: null,
          error: null,
          attempts: Number(row.attempts || 0) + 1,
          updated: now,
        });
        return true;
      });
      if (!ok) {
        throw new HubError(
          'Chỉ được thử lại Page đã báo lỗi rõ ràng. Page thành công hoặc chưa rõ kết quả được giữ nguyên.',
          409
        );
      }
    },

    async complete(id) {
      const ref = db.collection(COLLECTIONS.bulkPosts).doc(id);
      const now = stamp();
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().user_id !== userId) return;
        tx.update(ref, { status: 'completed', updated: now });
      });
    },
  };
}
