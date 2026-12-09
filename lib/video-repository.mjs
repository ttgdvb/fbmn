import { COLLECTIONS } from './firebase/collections.mjs';
import { encrypt, decrypt } from './security.mjs';
import { pageActionRepository } from './page-actions.mjs';

export function videoRepository(db, key, user, pageId) {
  const actions = pageActionRepository(db, user, pageId);

  async function decode(row) {
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      pageId: row.page_id,
      payload: JSON.parse(await decrypt(row.payload, key)),
      fileSize: row.file_size,
      session: row.session ? await decrypt(row.session, key) : null,
      videoId: row.video_id ?? null,
      startOffset: Number(row.start_offset || 0),
      endOffset: Number(row.end_offset || 0),
      state: row.state,
      expires: Number(row.expires || 0),
      updated: row.updated,
    };
  }

  return {
    actions,

    async get(id) {
      const snap = await db.collection(COLLECTIONS.videoUploads).doc(id).get();
      if (!snap.exists) return null;
      const row = snap.data();
      if (row.user_id !== user.id || row.page_id !== pageId) return null;
      return decode(row);
    },

    async list() {
      const snap = await db
        .collection(COLLECTIONS.videoUploads)
        .where('user_id', '==', user.id)
        .where('page_id', '==', pageId)
        .orderBy('updated', 'desc')
        .limit(10)
        .get();
      return Promise.all(snap.docs.map((doc) => decode(doc.data())));
    },

    async create(row) {
      const now = new Date().toISOString();
      await db.collection(COLLECTIONS.videoUploads).doc(row.id).create({
        id: row.id,
        user_id: user.id,
        page_id: pageId,
        payload: await encrypt(JSON.stringify(row.payload), key),
        file_size: row.fileSize,
        session: null,
        video_id: null,
        start_offset: Number(row.startOffset || 0),
        end_offset: Number(row.endOffset || 0),
        state: row.state,
        expires: row.expires,
        updated: now,
      });
    },

    async claim(id, from, to, offset) {
      const ref = db.collection(COLLECTIONS.videoUploads).doc(id);
      const now = new Date().toISOString();
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const row = snap.data();
        if (
          row.user_id !== user.id ||
          row.page_id !== pageId ||
          row.state !== from ||
          Number(row.start_offset || 0) !== offset
        ) {
          return false;
        }
        tx.update(ref, { state: to, updated: now });
        return true;
      });
    },

    async update(id, patch) {
      const columnMap = {
        state: 'state',
        startOffset: 'start_offset',
        endOffset: 'end_offset',
        session: 'session',
        videoId: 'video_id',
      };
      const updates = {};
      for (const [name, value] of Object.entries(patch)) {
        if (!columnMap[name]) throw new Error('Invalid upload update');
        updates[columnMap[name]] = name === 'session' ? await encrypt(value, key) : value;
      }
      updates.updated = new Date().toISOString();

      const ref = db.collection(COLLECTIONS.videoUploads).doc(id);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const row = snap.data();
        if (row.user_id !== user.id || row.page_id !== pageId) return;
        tx.update(ref, updates);
      });
    },
  };
}
