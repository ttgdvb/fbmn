import { COLLECTIONS } from './firebase/collections.mjs';
import { digest } from './security.mjs';
import { HubError } from './meta.mjs';

function auditActionLabel(kind) {
  if (kind === 'edit-post') return 'Sửa bài Page';
  if (kind === 'delete-post') return 'Xóa bài Page';
  if (kind === 'video') return 'Đăng video Page';
  if (kind === 'publish') return 'Đăng bài Page';
  return 'Trả lời Messenger';
}

export function pageActionRepository(db, user, pageId) {
  return {
    async find(id) {
      const snap = await db.collection(COLLECTIONS.pageActions).doc(id).get();
      if (!snap.exists) return null;
      const row = snap.data();
      return {
        userId: row.user_id,
        pageId: row.page_id,
        kind: row.kind,
        hash: row.request_hash,
        status: row.status,
        result: row.result,
      };
    },

    async reserve(identity) {
      const limitKey = await digest(`outbound|${user.id}|${pageId}`);
      const now = Date.now();
      const windowExpires = now + 60000;
      const limitRef = db.collection(COLLECTIONS.attempts).doc(limitKey);
      const actionRef = db.collection(COLLECTIONS.pageActions).doc(identity.id);

      return db.runTransaction(async (tx) => {
        const [limitSnap, actionSnap] = await Promise.all([
          tx.get(limitRef),
          tx.get(actionRef),
        ]);

        const prevLimit = limitSnap.exists ? limitSnap.data() : null;
        const activeCount =
          prevLimit && Number(prevLimit.expires || 0) > now
            ? Number(prevLimit.count || 0)
            : 0;
        if (activeCount + 1 > 10) {
          throw new HubError(
            'Tối đa 10 tác vụ mỗi phút trên một Page. Vui lòng chờ.',
            429
          );
        }

        if (actionSnap.exists) {
          return false;
        }

        const stamp = new Date().toISOString();
        tx.set(limitRef, {
          id: limitKey,
          count: activeCount + 1,
          expires:
            prevLimit && Number(prevLimit.expires || 0) > now
              ? prevLimit.expires
              : windowExpires,
        });
        tx.create(actionRef, {
          id: identity.id,
          user_id: user.id,
          page_id: pageId,
          kind: identity.kind,
          request_hash: identity.hash,
          status: 'processing',
          result: null,
          created: stamp,
          updated: stamp,
        });
        return true;
      });
    },

    async finish(identity, status, result) {
      const actionRef = db.collection(COLLECTIONS.pageActions).doc(identity.id);
      const auditId = crypto.randomUUID();
      const auditRef = db.collection(COLLECTIONS.auditLog).doc(auditId);
      const stamp = new Date().toISOString();

      await db.runTransaction(async (tx) => {
        const snap = await tx.get(actionRef);
        if (snap.exists) {
          const row = snap.data();
          if (row.user_id === user.id && row.page_id === pageId) {
            tx.update(actionRef, {
              status,
              result: result ? JSON.stringify(result) : null,
              updated: stamp,
            });
          }
        }
        tx.create(auditRef, {
          id: auditId,
          actor_id: user.id,
          actor_name: user.name,
          action: auditActionLabel(identity.kind),
          subject: pageId,
          detail: JSON.stringify({
            requestId: identity.id,
            status,
            ...(identity.kind === 'edit-post' || identity.kind === 'delete-post'
              ? { postId: result?.postId || null }
              : {}),
          }),
          created: stamp,
        });
      });
    },
  };
}
