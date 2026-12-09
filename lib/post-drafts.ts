import { getStorage } from './platform/storage';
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
  media: string;
  revision: number;
  status: string;
  post_id: string | null;
  scheduled_at: number | null;
  created: string;
  updated: string;
};

const bucket = () => getStorage();
const draftId = (id: unknown) => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new HubError('Mã nháp chưa hợp lệ.');
  }
  return id;
};

export async function draftRow(pageId: string, id: unknown) {
  const row = await database()
    .prepare('SELECT * FROM post_drafts WHERE id=? AND page_id=?')
    .bind(draftId(id), pageId)
    .first<Draft>();
  if (!row) throw new HubError('Bản nháp không tồn tại trên Page này.', 404);
  return row;
}

export async function listDrafts(pageId: string) {
  const rows = await database()
    .prepare(
      "SELECT d.*,u.name AS author FROM post_drafts d JOIN users u ON u.id=d.user_id WHERE d.page_id=? ORDER BY CASE WHEN d.status='draft' THEN 0 ELSE 1 END,d.updated DESC LIMIT 50"
    )
    .bind(pageId)
    .all<Draft & { author: string }>();
  return {
    drafts: await Promise.all(
      rows.results.map(async (row) => ({
        id: row.id,
        text: await decrypt(row.content, secretKey()),
        revision: row.revision,
        status: row.status.startsWith('sending:') ? 'uncertain' : row.status,
        postId: row.post_id,
        scheduledAt: row.scheduled_at,
        updated: row.updated,
        author: row.author,
        media: (JSON.parse(row.media) as Media[]).map((m, i) => ({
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
  const id = input.draftId ? draftId(input.draftId) : crypto.randomUUID();
  const old = input.draftId ? await draftRow(context.pageId, id) : null;
  if (old && (old.status !== 'draft' || Number(input.revision) !== old.revision)) {
    throw new HubError(
      'Nháp đã được thay đổi hoặc gửi lên Facebook. Tải lại danh sách trước khi sửa.',
      409
    );
  }
  if (!old) {
    const count = await database()
      .prepare("SELECT count(*) AS n FROM post_drafts WHERE page_id=? AND status='draft'")
      .bind(context.pageId)
      .first<{ n: number }>();
    if ((count?.n || 0) >= 50) {
      throw new HubError('Page đã có 50 bản nháp. Hãy mở bản nháp hiện có để cập nhật.');
    }
  }
  const media: Media[] = [];
  const revision = (old?.revision || 0) + 1;
  const now = new Date().toISOString();
  try {
    for (const photo of photos) {
      const key = `drafts/${context.pageId}/${id}/${crypto.randomUUID()}`;
      await bucket().put(key, await photo.arrayBuffer(), {
        httpMetadata: { contentType: photo.type },
      });
      media.push({
        key,
        name: String(photo.name || 'anh').slice(0, 180),
        type: photo.type,
        size: photo.size,
      });
    }
    const content = await encrypt(text, secretKey());
    const saved = old
      ? await database()
          .prepare(
            "UPDATE post_drafts SET content=?,media=?,revision=?,updated=? WHERE id=? AND page_id=? AND revision=? AND status='draft' RETURNING id"
          )
          .bind(
            content,
            JSON.stringify(media),
            revision,
            now,
            id,
            context.pageId,
            old.revision
          )
          .first()
      : await database()
          .prepare(
            "INSERT INTO post_drafts (id,page_id,user_id,content,media,revision,status,created,updated) VALUES (?,?,?,?,?,1,'draft',?,?) RETURNING id"
          )
          .bind(id, context.pageId, context.userId, content, JSON.stringify(media), now, now)
          .first();
    if (!saved) {
      throw new HubError('Nháp vừa được thay đổi ở màn khác. Tải lại trước khi lưu.', 409);
    }
  } catch (error) {
    for (const m of media) {
      try {
        await bucket().delete(m.key);
      } catch {
        /* Unreferenced upload; never return its key. */
      }
    }
    throw error;
  }
  if (old) {
    for (const m of JSON.parse(old.media) as Media[]) {
      try {
        await bucket().delete(m.key);
      } catch {
        /* Old private object remains inaccessible through the draft route. */
      }
    }
  }
  return { ok: true, draftId: id, revision };
}

export async function draftMedia(pageId: string, params: URLSearchParams) {
  const row = await draftRow(pageId, params.get('draftId'));
  const index = Number(params.get('index'));
  if (Number(params.get('revision')) !== row.revision || !Number.isInteger(index) || index < 0 || index > 9) {
    throw new HubError('Ảnh nháp đã thay đổi. Tải lại bản nháp.', 409);
  }
  const media = JSON.parse(row.media) as Media[];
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
  await database()
    .prepare(
      'UPDATE post_drafts SET status=?,post_id=?,scheduled_at=?,updated=? WHERE id=? AND page_id=? AND revision=? AND status=?'
    )
    .bind(
      result.scheduledAt ? 'scheduled' : 'published',
      result.postId,
      result.scheduledAt || null,
      new Date().toISOString(),
      input.draftId,
      pageId,
      Number(input.revision),
      `sending:${input.requestId}`
    )
    .run();
}

export async function claimDraft(pageId: string, input: Record<string, unknown>) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      String(input.requestId || '')
    )
  ) {
    throw new HubError('Mã yêu cầu chưa hợp lệ.');
  }
  const row = await database()
    .prepare(
      "UPDATE post_drafts SET status=? WHERE id=? AND page_id=? AND revision=? AND status='draft' RETURNING id"
    )
    .bind(
      `sending:${input.requestId}`,
      draftId(input.draftId),
      pageId,
      Number(input.revision)
    )
    .first();
  if (!row) {
    throw new HubError(
      'Nháp đã thay đổi hoặc đang được gửi ở màn khác. Tải lại trước khi thao tác.',
      409
    );
  }
}

export async function releaseDraft(pageId: string, input: Record<string, unknown>) {
  await database()
    .prepare("UPDATE post_drafts SET status='draft' WHERE id=? AND page_id=? AND status=?")
    .bind(input.draftId, pageId, `sending:${input.requestId}`)
    .run();
}
