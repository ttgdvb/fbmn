import { HubError } from './meta.mjs';
import { randomSecret, passwordHash } from './security.mjs';

type Row = Record<string, any>;
export function validatedPassword(value: unknown) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) throw new HubError('Mật khẩu cần từ 12 đến 128 ký tự.');
  return value;
}
export function auditStatement(db: D1Database, actor: Row, action: string, subject: string, detail = '') {
  return db.prepare('INSERT INTO audit_log (id,actor_id,actor_name,action,subject,detail,created) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor.id, actor.name, action, subject, detail, new Date().toISOString());
}
async function employee(db: D1Database, id: unknown, includeDeleted = false) {
  if (typeof id !== 'string') throw new HubError('Tài khoản chưa hợp lệ.');
  const target = await db.prepare('SELECT id,name,username,owner,active,deleted_at FROM users WHERE id=?').bind(id).first<Row>();
  if (!target) throw new HubError('Không tìm thấy tài khoản.', 404);
  if (target.owner) throw new HubError('Không thể sửa, khóa hoặc xóa tài khoản admin trong quản lý nhân sự.', 403);
  if (target.deleted_at && !includeDeleted) throw new HubError('Tài khoản đã xóa. Khôi phục trước khi thay đổi thông tin hoặc quyền.', 409);
  return target;
}

async function validatedGrants(db: D1Database, value: unknown) {
  if (!Array.isArray(value) || value.length > 500) throw new HubError('Danh sách quyền chưa hợp lệ.');
  const ids = new Set<string>();
  const grants: { pageId: string; role: 'viewer' | 'manager'; canPublish: boolean; canMessage: boolean }[] = [];
  for (const grant of value) {
    if (!grant || typeof grant.pageId !== 'string' || !/^\d+$/.test(grant.pageId) || !['viewer', 'manager'].includes(grant.role) || ids.has(grant.pageId)) throw new HubError('Mỗi Page chỉ có một quyền Xem hoặc Quản lý.');
    ids.add(grant.pageId);
    if ((grant.canPublish !== undefined && typeof grant.canPublish !== 'boolean') || (grant.canMessage !== undefined && typeof grant.canMessage !== 'boolean')) throw new HubError('Quyền đăng bài và Messenger cần có giá trị bật hoặc tắt.');
    grants.push({ pageId: grant.pageId, role: grant.role, canPublish: grant.canPublish === true, canMessage: grant.canMessage === true });
  }
  const catalog = (await db.prepare('SELECT id FROM pages').all<Row>()).results;
  const available = new Set(catalog.map(p => p.id));
  if ([...ids].some(id => !available.has(id))) throw new HubError('Có Page không thuộc hệ thống. Vui lòng tải lại.', 409);
  return grants;
}

function grantStatements(db: D1Database, userId: string, grants: { pageId: string; role: string; canPublish: boolean; canMessage: boolean }[]) {
  return grants.map(g => db.prepare('INSERT INTO page_access (user_id,page_id,role,can_publish,can_message,updated) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL)').bind(userId, g.pageId, g.role, g.canPublish ? 1 : 0, g.canMessage ? 1 : 0, new Date().toISOString(), userId));
}

export async function manageAccounts(db: D1Database, actor: Row, body: Row) {
  if (!['createUser', 'savePermissions', 'setUserActive', 'resetUserPassword', 'updateUser', 'deleteUser', 'restoreUser'].includes(body.action)) return null;
  if (!actor.owner) throw new HubError('Chỉ admin được quản lý tài khoản và phân quyền Page.', 403);
  if (body.action === 'createUser') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!name || name.length > 80 || !/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(username)) throw new HubError('Nhập họ tên và tên đăng nhập hợp lệ từ 3 đến 64 ký tự.');
    const grants = await validatedGrants(db, body.grants === undefined ? [] : body.grants);
    const password = validatedPassword(body.password), id = crypto.randomUUID(), salt = randomSecret();
    const hash = await passwordHash(password, salt);
    if (await db.prepare('SELECT id FROM users WHERE username=?').bind(username).first()) throw new HubError('Tên đăng nhập đã được dùng, kể cả tài khoản trong mục Đã xóa.', 409);
    try {
      await db.batch([
        db.prepare('INSERT INTO users (id,name,username,salt,password_hash,owner,created,active,must_change_password) VALUES (?,?,?,?,?,0,?,1,1)').bind(id, name, username, salt, hash, new Date().toISOString()),
        ...grantStatements(db, id, grants),
        auditStatement(db, actor, 'Tạo tài khoản', username, name),
        ...(grants.length ? [auditStatement(db, actor, 'Giao Page khi tạo tài khoản', username, JSON.stringify(grants))] : []),
      ]);
    } catch { throw new HubError('Chưa tạo được tài khoản. Kiểm tra tên đăng nhập hoặc thử lại.', 409); }
    return { ok: true, userId: id, username, assignedPageCount: grants.length };
  }
  const target = await employee(db, body.userId, ['deleteUser', 'restoreUser'].includes(body.action));
  if (body.action === 'deleteUser') {
    if (target.deleted_at) return { ok: true };
    await db.batch([
      db.prepare('UPDATE users SET deleted_at=?,active=0 WHERE id=? AND owner=0 AND deleted_at IS NULL').bind(new Date().toISOString(), target.id),
      db.prepare('DELETE FROM sessions WHERE user_id=?').bind(target.id),
      db.prepare('DELETE FROM page_access WHERE user_id=?').bind(target.id),
      auditStatement(db, actor, 'Xóa mềm tài khoản', target.username, target.name),
    ]);
    return { ok: true };
  }
  if (body.action === 'restoreUser') {
    if (!target.deleted_at) throw new HubError('Tài khoản này không nằm trong mục Đã xóa.', 409);
    await db.batch([
      db.prepare('UPDATE users SET deleted_at=NULL,active=0,must_change_password=1 WHERE id=? AND owner=0 AND deleted_at IS NOT NULL').bind(target.id),
      db.prepare('DELETE FROM sessions WHERE user_id=?').bind(target.id),
      db.prepare('DELETE FROM page_access WHERE user_id=?').bind(target.id),
      auditStatement(db, actor, 'Khôi phục tài khoản', target.username, 'Giữ khóa, không có quyền Page'),
    ]);
    return { ok: true };
  }
  if (body.action === 'updateUser') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!name || name.length > 80 || !/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(username)) throw new HubError('Nhập họ tên tối đa 80 ký tự và tên đăng nhập hợp lệ từ 3 đến 64 ký tự.');
    if (body.originalName !== target.name || body.originalUsername !== target.username) throw new HubError('Thông tin đã được cập nhật ở màn khác. Đóng biểu mẫu và tải lại danh sách trước khi sửa.', 409);
    if (await db.prepare('SELECT id FROM users WHERE username=? AND id<>?').bind(username, target.id).first()) throw new HubError('Tên đăng nhập đã được dùng, kể cả tài khoản trong mục Đã xóa.', 409);
    if (name === target.name && username === target.username) return { ok: true, username };
    try {
      await db.batch([
        db.prepare('UPDATE users SET name=?,username=? WHERE id=? AND owner=0 AND deleted_at IS NULL').bind(name, username, target.id),
        ...(username !== target.username ? [db.prepare('DELETE FROM sessions WHERE user_id=?').bind(target.id)] : []),
        auditStatement(db, actor, 'Sửa thông tin tài khoản', username, JSON.stringify({ userId: target.id, before: { name: target.name, username: target.username }, after: { name, username } })),
      ]);
    } catch { throw new HubError('Chưa lưu được thông tin. Tên đăng nhập có thể vừa được dùng; vui lòng tải lại và thử lại.', 409); }
    return { ok: true, username };
  }
  if (body.action === 'savePermissions') {
    const grants = await validatedGrants(db, body.grants);
    await db.batch([
      db.prepare('DELETE FROM page_access WHERE user_id=?').bind(target.id),
      ...grantStatements(db, target.id, grants),
      auditStatement(db, actor, 'Cập nhật quyền Page', target.username, JSON.stringify(grants)),
    ]);
    return { ok: true };
  }
  if (body.action === 'setUserActive') {
    if (typeof body.active !== 'boolean') throw new HubError('Trạng thái tài khoản chưa hợp lệ.');
    await db.batch([
      db.prepare('UPDATE users SET active=? WHERE id=? AND owner=0 AND deleted_at IS NULL').bind(body.active ? 1 : 0, target.id),
      db.prepare('DELETE FROM sessions WHERE user_id=?').bind(target.id),
      auditStatement(db, actor, body.active ? 'Mở khóa tài khoản' : 'Khóa tài khoản', target.username),
    ]);
    return { ok: true };
  }
  const password = validatedPassword(body.password), salt = randomSecret();
  await db.batch([
    db.prepare('UPDATE users SET salt=?,password_hash=?,must_change_password=1 WHERE id=? AND owner=0 AND deleted_at IS NULL').bind(salt, await passwordHash(password, salt), target.id),
    db.prepare('DELETE FROM sessions WHERE user_id=?').bind(target.id),
    auditStatement(db, actor, 'Đặt lại mật khẩu', target.username),
  ]);
  return { ok: true };
}
