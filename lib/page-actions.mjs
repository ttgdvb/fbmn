import { digest } from './security.mjs';
import { HubError } from './meta.mjs';

export function pageActionRepository(db, user, pageId, audit) {
  return {
    async find(id) {
      const row = await db.prepare('SELECT user_id,page_id,kind,request_hash,status,result FROM page_actions WHERE id=?').bind(id).first();
      return row ? { userId: row.user_id, pageId: row.page_id, kind: row.kind, hash: row.request_hash, status: row.status, result: row.result } : null;
    },
    async reserve(identity) {
      const key = await digest(`outbound|${user.id}|${pageId}`), now = Date.now();
      const limit = await db.prepare('INSERT INTO attempts (id,count,expires) VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET count=CASE WHEN expires>? THEN count+1 ELSE 1 END,expires=CASE WHEN expires>? THEN expires ELSE ? END RETURNING count').bind(key, now + 60000, now, now, now + 60000).first();
      if (limit && limit.count > 10) throw new HubError('Tối đa 10 tác vụ mỗi phút trên một Page. Vui lòng chờ.', 429);
      return !!await db.prepare("INSERT INTO page_actions (id,user_id,page_id,kind,request_hash,status,created,updated) VALUES (?,?,?,?,?,'processing',?,?) ON CONFLICT(id) DO NOTHING RETURNING id").bind(identity.id, user.id, pageId, identity.kind, identity.hash, new Date().toISOString(), new Date().toISOString()).first();
    },
    async finish(identity, status, result) {
      await db.batch([
        db.prepare('UPDATE page_actions SET status=?,result=?,updated=? WHERE id=? AND user_id=? AND page_id=?').bind(status, result ? JSON.stringify(result) : null, new Date().toISOString(), identity.id, user.id, pageId),
        audit(db, user, identity.kind === 'edit-post' ? 'Sửa bài Page' : identity.kind === 'delete-post' ? 'Xóa bài Page' : identity.kind === 'video' ? 'Đăng video Page' : identity.kind === 'publish' ? 'Đăng bài Page' : 'Trả lời Messenger', pageId, JSON.stringify({ requestId: identity.id, status, ...(identity.kind==='edit-post'||identity.kind==='delete-post'?{postId:result?.postId||null}:{}) })),
      ]);
    },
  };
}
