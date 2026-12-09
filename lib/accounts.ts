import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { COLLECTIONS, pageAccessDocId } from './firebase/collections.mjs';
import { HubError } from './meta.mjs';
import { randomSecret, passwordHash } from './security.mjs';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function validatedPassword(value: unknown) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) {
    throw new HubError('Mật khẩu cần từ 12 đến 128 ký tự.');
  }
  return value;
}

export function auditRecord(
  actor: Row,
  action: string,
  subject: string,
  detail = ''
) {
  const id = crypto.randomUUID();
  return {
    id,
    data: {
      id,
      actor_id: actor.id,
      actor_name: actor.name,
      action,
      subject,
      detail,
      created: new Date().toISOString(),
    },
  };
}

export function writeAuditInTx(
  db: Firestore,
  tx: Transaction,
  actor: Row,
  action: string,
  subject: string,
  detail = ''
) {
  const entry = auditRecord(actor, action, subject, detail);
  tx.create(db.collection(COLLECTIONS.auditLog).doc(entry.id), entry.data);
}

type GrantInput = {
  pageId: string;
  role: 'viewer' | 'manager';
  canPublish: boolean;
  canMessage: boolean;
};

function parseGrantsInput(value: unknown): GrantInput[] {
  if (!Array.isArray(value) || value.length > 500) {
    throw new HubError('Danh sách quyền chưa hợp lệ.');
  }
  const ids = new Set<string>();
  const grants: GrantInput[] = [];
  for (const grant of value) {
    if (
      !grant ||
      typeof grant.pageId !== 'string' ||
      !/^\d+$/.test(grant.pageId) ||
      !['viewer', 'manager'].includes(grant.role) ||
      ids.has(grant.pageId)
    ) {
      throw new HubError('Mỗi Page chỉ có một quyền Xem hoặc Quản lý.');
    }
    ids.add(grant.pageId);
    if (
      (grant.canPublish !== undefined && typeof grant.canPublish !== 'boolean') ||
      (grant.canMessage !== undefined && typeof grant.canMessage !== 'boolean')
    ) {
      throw new HubError('Quyền đăng bài và Messenger cần có giá trị bật hoặc tắt.');
    }
    grants.push({
      pageId: grant.pageId,
      role: grant.role,
      canPublish: grant.canPublish === true,
      canMessage: grant.canMessage === true,
    });
  }
  return grants;
}

function assertEmployeeDoc(target: Row | undefined, includeDeleted = false): Row {
  if (!target) throw new HubError('Không tìm thấy tài khoản.', 404);
  if (target.owner) {
    throw new HubError(
      'Không thể sửa, khóa hoặc xóa tài khoản admin trong quản lý nhân sự.',
      403
    );
  }
  if (target.deleted_at && !includeDeleted) {
    throw new HubError(
      'Tài khoản đã xóa. Khôi phục trước khi thay đổi thông tin hoặc quyền.',
      409
    );
  }
  return target;
}

export async function manageAccounts(db: Firestore, actor: Row, body: Row) {
  if (
    ![
      'createUser',
      'savePermissions',
      'setUserActive',
      'resetUserPassword',
      'updateUser',
      'deleteUser',
      'restoreUser',
    ].includes(body.action)
  ) {
    return null;
  }
  if (!actor.owner) {
    throw new HubError('Chỉ admin được quản lý tài khoản và phân quyền Page.', 403);
  }

  if (body.action === 'createUser') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username =
      typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!name || name.length > 80 || !/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(username)) {
      throw new HubError('Nhập họ tên và tên đăng nhập hợp lệ từ 3 ký tự đến 64 ký tự.');
    }
    const grants = parseGrantsInput(body.grants === undefined ? [] : body.grants);
    const password = validatedPassword(body.password);
    const id = crypto.randomUUID();
    const salt = randomSecret();
    const hash = await passwordHash(password, salt);
    const now = new Date().toISOString();

    await db.runTransaction(async (tx) => {
      const usernameRef = db.collection(COLLECTIONS.usernames).doc(username);
      const usernameSnap = await tx.get(usernameRef);
      if (usernameSnap.exists) {
        throw new HubError(
          'Tên đăng nhập đã được dùng, kể cả tài khoản trong mục Đã xóa.',
          409
        );
      }

      if (grants.length) {
        const pageRefs = grants.map((g) => db.collection(COLLECTIONS.pages).doc(g.pageId));
        const pageSnaps = await tx.getAll(...pageRefs);
        if (pageSnaps.some((snap) => !snap.exists)) {
          throw new HubError('Có Page không thuộc hệ thống. Vui lòng tải lại.', 409);
        }
      }

      tx.create(db.collection(COLLECTIONS.users).doc(id), {
        id,
        name,
        username,
        salt,
        password_hash: hash,
        owner: 0,
        active: 1,
        must_change_password: 1,
        created: now,
        last_login: null,
        deleted_at: null,
        session_version: 1,
      });
      tx.create(usernameRef, {
        userId: id,
        deletedAt: null,
      });
      for (const g of grants) {
        tx.create(
          db.collection(COLLECTIONS.pageAccess).doc(pageAccessDocId(id, g.pageId)),
          {
            user_id: id,
            page_id: g.pageId,
            role: g.role,
            can_publish: g.canPublish ? 1 : 0,
            can_message: g.canMessage ? 1 : 0,
            updated: now,
          }
        );
      }
      writeAuditInTx(db, tx, actor, 'Tạo tài khoản', username, name);
      if (grants.length) {
        writeAuditInTx(
          db,
          tx,
          actor,
          'Giao Page khi tạo tài khoản',
          username,
          JSON.stringify(grants)
        );
      }
    });

    return { ok: true, userId: id, username, assignedPageCount: grants.length };
  }

  if (typeof body.userId !== 'string') {
    throw new HubError('Tài khoản chưa hợp lệ.');
  }
  const targetId = body.userId;
  const userRef = db.collection(COLLECTIONS.users).doc(targetId);

  if (body.action === 'deleteUser') {
    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(userRef);
      const target = assertEmployeeDoc(
        targetSnap.exists ? (targetSnap.data() as Row) : undefined,
        true
      );
      if (target.deleted_at) return;

      const accessQuery = db
        .collection(COLLECTIONS.pageAccess)
        .where('user_id', '==', target.id);
      const sessionsQuery = db
        .collection(COLLECTIONS.sessions)
        .where('user_id', '==', target.id)
        .limit(100);
      const usernameRef = db.collection(COLLECTIONS.usernames).doc(target.username);
      const [accessSnaps, sessionSnaps, usernameSnap] = await Promise.all([
        tx.get(accessQuery),
        tx.get(sessionsQuery),
        tx.get(usernameRef),
      ]);

      const now = new Date().toISOString();
      tx.update(userRef, {
        deleted_at: now,
        active: 0,
        session_version: Number(target.session_version || 1) + 1,
      });
      if (usernameSnap.exists) {
        tx.update(usernameRef, { deletedAt: now });
      }
      for (const snap of accessSnaps.docs) tx.delete(snap.ref);
      for (const snap of sessionSnaps.docs) tx.delete(snap.ref);
      writeAuditInTx(db, tx, actor, 'Xóa mềm tài khoản', target.username, target.name);
    });
    return { ok: true };
  }

  if (body.action === 'restoreUser') {
    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(userRef);
      const target = assertEmployeeDoc(
        targetSnap.exists ? (targetSnap.data() as Row) : undefined,
        true
      );
      if (!target.deleted_at) {
        throw new HubError('Tài khoản này không nằm trong mục Đã xóa.', 409);
      }

      const accessQuery = db
        .collection(COLLECTIONS.pageAccess)
        .where('user_id', '==', target.id);
      const sessionsQuery = db
        .collection(COLLECTIONS.sessions)
        .where('user_id', '==', target.id)
        .limit(100);
      const usernameRef = db.collection(COLLECTIONS.usernames).doc(target.username);
      const [accessSnaps, sessionSnaps, usernameSnap] = await Promise.all([
        tx.get(accessQuery),
        tx.get(sessionsQuery),
        tx.get(usernameRef),
      ]);

      tx.update(userRef, {
        deleted_at: null,
        active: 0,
        must_change_password: 1,
        session_version: Number(target.session_version || 1) + 1,
      });
      if (usernameSnap.exists) {
        tx.update(usernameRef, { deletedAt: null });
      }
      for (const snap of accessSnaps.docs) tx.delete(snap.ref);
      for (const snap of sessionSnaps.docs) tx.delete(snap.ref);
      writeAuditInTx(
        db,
        tx,
        actor,
        'Khôi phục tài khoản',
        target.username,
        'Giữ khóa, không có quyền Page'
      );
    });
    return { ok: true };
  }

  if (body.action === 'updateUser') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username =
      typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!name || name.length > 80 || !/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(username)) {
      throw new HubError(
        'Nhập họ tên tối đa 80 ký tự và tên đăng nhập hợp lệ từ 3 đến 64 ký tự.'
      );
    }

    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(userRef);
      const target = assertEmployeeDoc(
        targetSnap.exists ? (targetSnap.data() as Row) : undefined,
        false
      );
      if (body.originalName !== target.name || body.originalUsername !== target.username) {
        throw new HubError(
          'Thông tin đã được cập nhật ở màn khác. Đóng biểu mẫu và tải lại danh sách trước khi sửa.',
          409
        );
      }

      const usernameChanged = username !== target.username;
      const newUsernameRef = db.collection(COLLECTIONS.usernames).doc(username);
      const oldUsernameRef = db.collection(COLLECTIONS.usernames).doc(target.username);

      let newUsernameSnap = null;
      let sessionSnaps = null;
      if (usernameChanged) {
        [newUsernameSnap, sessionSnaps] = await Promise.all([
          tx.get(newUsernameRef),
          tx.get(
            db
              .collection(COLLECTIONS.sessions)
              .where('user_id', '==', target.id)
              .limit(100)
          ),
        ]);
        if (newUsernameSnap.exists && newUsernameSnap.data()?.userId !== target.id) {
          throw new HubError(
            'Tên đăng nhập đã được dùng, kể cả tài khoản trong mục Đã xóa.',
            409
          );
        }
      }

      if (name === target.name && !usernameChanged) {
        return;
      }

      tx.update(userRef, {
        name,
        username,
        ...(usernameChanged
          ? { session_version: Number(target.session_version || 1) + 1 }
          : {}),
      });

      if (usernameChanged) {
        tx.delete(oldUsernameRef);
        tx.create(newUsernameRef, { userId: target.id, deletedAt: null });
        for (const snap of sessionSnaps?.docs || []) tx.delete(snap.ref);
      }

      writeAuditInTx(
        db,
        tx,
        actor,
        'Sửa thông tin tài khoản',
        username,
        JSON.stringify({
          userId: target.id,
          before: { name: target.name, username: target.username },
          after: { name, username },
        })
      );
    });

    return { ok: true, username };
  }

  if (body.action === 'savePermissions') {
    const grants = parseGrantsInput(body.grants);
    const now = new Date().toISOString();

    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(userRef);
      const target = assertEmployeeDoc(
        targetSnap.exists ? (targetSnap.data() as Row) : undefined,
        false
      );

      const accessQuery = db
        .collection(COLLECTIONS.pageAccess)
        .where('user_id', '==', target.id);
      const pageRefs = grants.map((g) => db.collection(COLLECTIONS.pages).doc(g.pageId));

      const [existingAccess, ...pageSnaps] = await Promise.all([
        tx.get(accessQuery),
        ...(pageRefs.length ? [tx.getAll(...pageRefs)] : []),
      ]);

      if (pageSnaps.length && pageSnaps[0].some((snap) => !snap.exists)) {
        throw new HubError('Có Page không thuộc hệ thống. Vui lòng tải lại.', 409);
      }

      const desiredIds = new Set(grants.map((g) => pageAccessDocId(target.id, g.pageId)));
      for (const snap of existingAccess.docs) {
        if (!desiredIds.has(snap.id)) {
          tx.delete(snap.ref);
        }
      }
      for (const g of grants) {
        tx.set(
          db.collection(COLLECTIONS.pageAccess).doc(pageAccessDocId(target.id, g.pageId)),
          {
            user_id: target.id,
            page_id: g.pageId,
            role: g.role,
            can_publish: g.canPublish ? 1 : 0,
            can_message: g.canMessage ? 1 : 0,
            updated: now,
          }
        );
      }
      writeAuditInTx(
        db,
        tx,
        actor,
        'Cập nhật quyền Page',
        target.username,
        JSON.stringify(grants)
      );
    });
    return { ok: true };
  }

  if (body.action === 'setUserActive') {
    if (typeof body.active !== 'boolean') {
      throw new HubError('Trạng thái tài khoản chưa hợp lệ.');
    }
    const nextActive = body.active ? 1 : 0;
    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(userRef);
      const target = assertEmployeeDoc(
        targetSnap.exists ? (targetSnap.data() as Row) : undefined,
        false
      );
      const sessionSnaps = await tx.get(
        db.collection(COLLECTIONS.sessions).where('user_id', '==', target.id).limit(100)
      );
      tx.update(userRef, {
        active: nextActive,
        session_version: Number(target.session_version || 1) + 1,
      });
      for (const snap of sessionSnaps.docs) tx.delete(snap.ref);
      writeAuditInTx(
        db,
        tx,
        actor,
        body.active ? 'Mở khóa tài khoản' : 'Khóa tài khoản',
        target.username
      );
    });
    return { ok: true };
  }

  const password = validatedPassword(body.password);
  const salt = randomSecret();
  const hash = await passwordHash(password, salt);

  await db.runTransaction(async (tx) => {
    const targetSnap = await tx.get(userRef);
    const target = assertEmployeeDoc(
      targetSnap.exists ? (targetSnap.data() as Row) : undefined,
      false
    );
    const sessionSnaps = await tx.get(
      db.collection(COLLECTIONS.sessions).where('user_id', '==', target.id).limit(100)
    );
    tx.update(userRef, {
      salt,
      password_hash: hash,
      must_change_password: 1,
      session_version: Number(target.session_version || 1) + 1,
    });
    for (const snap of sessionSnaps.docs) tx.delete(snap.ref);
    writeAuditInTx(db, tx, actor, 'Đặt lại mật khẩu', target.username);
  });
  return { ok: true };
}
