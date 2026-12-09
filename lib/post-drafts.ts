import { getMediaStorage } from './firebase/storage';
import { COLLECTIONS, commitBatches } from './firebase/collections.mjs';
import { database, secretKey } from './core';
import { encrypt, decrypt } from './security.mjs';
import { HubError } from './meta.mjs';
import { validatePhotos } from './social-media.mjs';

type Media = { key: string; name: string; type: string; size: number };
type Draft = {
  id: string;
  page_id: string;
  user_id: string;
  content: string;
  media: Media[] | string;
  revision: number;
  status: string;
  post_id: string | null;
  scheduled_at: number | null;
  created: string;
  updated: string;
};

const bucket = () => getMediaStorage();

const draftId = (id: unknown) => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new HubError('Mã nháp chưa hợp lệ.');
  }
  return id;
};

function parseMedia(value: Media[] | string | undefined): Media[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function draftRow(pageId: string, id: unknown) {
  const snap = await database()
    .collection(COLLECTIONS.postDrafts)
    .doc(draftId(id))
    .get();
  if (!snap.exists) {
    throw new HubError('Bản nháp không tồn tại trên Page này.', 404);
  }
  const row = snap.data() as Draft;
  if (row.page_id !== pageId) {
    throw new HubError('Bản nháp không tồn tại trên Page này.', 404);
  }
  return row;
}

export async function listDrafts(pageId: string) {
  const db = database();
  const snap = await db
    .collection(COLLECTIONS.postDrafts)
    .where('page_id', '==', pageId)
    .orderBy('updated', 'desc')
    .limit(50)
    .get();

  const rows = snap.docs
    .map((d) => d.data() as Draft)
    .sort((a, b) => {
      const aDraft = a.status === 'draft' ? 0 : 1;
      const bDraft = b.status === 'draft' ? 0 : 1;
      if (aDraft !== bDraft) return aDraft - bDraft;
      return String(b.updated).localeCompare(String(a.updated));
    });

  const userIds = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
  const userSnaps = userIds.length
    ? await db.getAll(...userIds.map((uid) => db.collection(COLLECTIONS.users).doc(uid)))
    : [];
  const authorMap = new Map(
    userSnaps.filter((s) => s.exists).map((s) => [s.id, String(s.data()?.name || '')])
  );

  return {
    drafts: await Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        text: await decrypt(row.content, secretKey()),
        revision: row.revision,
        status: row.status.startsWith('sending:') ? 'uncertain' : row.status,
        postId: row.post_id,
        scheduledAt: row.scheduled_at,
        updated: row.updated,
        author: authorMap.get(row.user_id) || 'Nhân viên',
        media: parseMedia(row.media).map((m, i) => ({
          name: m.name,
          size: m.size,
          type: m.type,
          url: `/api/page-tools?view=draft-media&pageId=${pageId}&draftId=${row.id}&revision=${row.revision}&index=${i}`,
        })),
      }))
    ),
  };
}

export async function saveDraft(
  context: { pageId: string; userId: string },
  input: Record<string, unknown>
) {
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  const photos = await validatePhotos((input.photos as unknown[]) || []);
  if ((!text && !photos.length) || text.length > 20000) {
    throw new HubError('Nháp cần nội dung hoặc ảnh, tối đa 20.000 ký tự.');
  }

  const isUpdate = Boolean(input.draftId);
  const id = isUpdate ? draftId(input.draftId) : crypto.randomUUID();
  const db = database();
  const draftRef = db.collection(COLLECTIONS.postDrafts).doc(id);

  // Fast pre-flight validation before uploading binaries to Cloud Storage
  if (isUpdate) {
    const pre = await draftRow(context.pageId, id);
    if (pre.status !== 'draft' || Number(input.revision) !== pre.revision) {
      throw new HubError(
        'Nháp đã được thay đổi hoặc gửi lên Facebook. Tải lại danh sách trước khi sửa.',
        409
      );
    }
  } else {
    const countSnap = await db
      .collection(COLLECTIONS.postDrafts)
      .where('page_id', '==', context.pageId)
      .where('status', '==', 'draft')
      .get();
    if (countSnap.size >= 50) {
      throw new HubError('Page đã có 50 bản nháp. Hãy mở bản nháp hiện có để cập nhật.');
    }
  }

  const media: Media[] = [];
  const now = new Date().toISOString();
  let previousMedia: Media[] = [];
  let newRevision = 1;

  try {
    for (const photo of photos) {
      const key = `drafts/${context.pageId}/${id}/${crypto.randomUUID()}`;
      await bucket().put(key, await photo.arrayBuffer(), {
        contentType: photo.type,
      });
      media.push({
        key,
        name: String(photo.name || 'anh').slice(0, 180),
        type: photo.type,
        size: photo.size,
      });
    }

    const content = await encrypt(text, secretKey());

    await db.runTransaction(async (tx) => {
      if (isUpdate) {
        const snap = await tx.get(draftRef);
        if (!snap.exists) {
          throw new HubError('Bản nháp không tồn tại trên Page này.', 404);
        }
        const old = snap.data() as Draft;
        if (
          old.page_id !== context.pageId ||
          old.status !== 'draft' ||
          old.revision !== Number(input.revision)
        ) {
          throw new HubError(
            'Nháp vừa được thay đổi ở màn khác. Tải lại trước khi lưu.',
            409
          );
        }
        previousMedia = parseMedia(old.media);
        newRevision = old.revision + 1;
        tx.update(draftRef, {
          content,
          media,
          revision: newRevision,
          updated: now,
        });
      } else {
        const existingSnap = await tx.get(draftRef);
        if (existingSnap.exists) {
          throw new HubError(
            'Nháp vừa được thay đổi ở màn khác. Tải lại trước khi lưu.',
            409
          );
        }
        const activeSnap = await tx.get(
          db
            .collection(COLLECTIONS.postDrafts)
            .where('page_id', '==', context.pageId)
            .where('status', '==', 'draft')
        );
        if (activeSnap.size >= 50) {
          throw new HubError(
            'Page đã có 50 bản nháp. Hãy mở bản nháp hiện có để cập nhật.'
          );
        }
        newRevision = 1;
        tx.create(draftRef, {
          id,
          page_id: context.pageId,
          user_id: context.userId,
          content,
          media,
          revision: 1,
          status: 'draft',
          post_id: null,
          scheduled_at: null,
          created: now,
          updated: now,
        });
      }
    });
  } catch (error) {
    if (media.length) {
      try {
        await bucket().delete(media.map((m) => m.key));
      } catch {
        /* Unreferenced upload; never return its key. */
      }
    }
    throw error;
  }

  if (previousMedia.length) {
    try {
      await bucket().delete(previousMedia.map((m) => m.key));
    } catch {
      /* Old private object remains inaccessible through the draft route. */
    }
  }

  return { ok: true, draftId: id, revision: newRevision };
}

export async function draftMedia(pageId: string, params: URLSearchParams) {
  const row = await draftRow(pageId, params.get('draftId'));
  const index = Number(params.get('index'));
  if (
    Number(params.get('revision')) !== row.revision ||
    !Number.isInteger(index) ||
    index < 0 ||
    index > 9
  ) {
    throw new HubError('Ảnh nháp đã thay đổi. Tải lại bản nháp.', 409);
  }
  const media = parseMedia(row.media);
  const file = media[index];
  if (!file) throw new HubError('Không có ảnh này.', 404);
  const object = await bucket().get(file.key);
  if (!object) throw new HubError('Ảnh nháp không còn khả dụng.', 404);
  return new Response(object.body, {
    headers: {
      'content-type': file.type,
      'content-length': String(object.size),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
      'referrer-policy': 'no-referrer',
    },
  });
}

export async function finishDraft(
  pageId: string,
  input: Record<string, unknown>,
  result: Record<string, unknown>
) {
  if (!input.draftId) return;
  const db = database();
  const ref = db.collection(COLLECTIONS.postDrafts).doc(draftId(input.draftId));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const row = snap.data() as Draft;
    if (
      row.page_id !== pageId ||
      row.revision !== Number(input.revision) ||
      row.status !== `sending:${input.requestId}`
    ) {
      return;
    }
    tx.update(ref, {
      status: result.scheduledAt ? 'scheduled' : 'published',
      post_id: result.postId ?? null,
      scheduled_at: result.scheduledAt || null,
      updated: new Date().toISOString(),
    });
  });
}

export async function claimDraft(pageId: string, input: Record<string, unknown>) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      String(input.requestId || '')
    )
  ) {
    throw new HubError('Mã yêu cầu chưa hợp lệ.');
  }
  const id = draftId(input.draftId);
  const db = database();
  const ref = db.collection(COLLECTIONS.postDrafts).doc(id);
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const row = snap.data() as Draft;
    if (
      row.page_id !== pageId ||
      row.revision !== Number(input.revision) ||
      row.status !== 'draft'
    ) {
      return false;
    }
    tx.update(ref, { status: `sending:${input.requestId}` });
    return true;
  });
  if (!claimed) {
    throw new HubError(
      'Nháp đã thay đổi hoặc đang được gửi ở màn khác. Tải lại trước khi thao tác.',
      409
    );
  }
}

export async function releaseDraft(pageId: string, input: Record<string, unknown>) {
  if (!input.draftId) return;
  const db = database();
  const ref = db.collection(COLLECTIONS.postDrafts).doc(draftId(input.draftId));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const row = snap.data() as Draft;
    if (row.page_id === pageId && row.status === `sending:${input.requestId}`) {
      tx.update(ref, { status: 'draft' });
    }
  });
}

export async function markDraftDeleted(pageId: string, postId: string) {
  const db = database();
  const snap = await db
    .collection(COLLECTIONS.postDrafts)
    .where('page_id', '==', pageId)
    .where('post_id', '==', postId)
    .get();
  if (snap.empty) return;
  const now = new Date().toISOString();
  await commitBatches(
    db,
    snap.docs.map(
      (doc) => (batch: FirebaseFirestore.WriteBatch) =>
        batch.update(doc.ref, { status: 'deleted', updated: now })
    )
  );
}
