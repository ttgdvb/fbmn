import type { Firestore } from 'firebase-admin/firestore';
import { getFirestoreDb } from './firebase/admin';
import { getRuntimeConfig } from './firebase/config';
import { isBootstrapConfigured, verifyBootstrapSecret } from './firebase/bootstrap';
import { COLLECTIONS, commitBatches, pageAccessDocId } from './firebase/collections.mjs';
import { HubError, listManagedPages, metaRequest, exchangeCode } from './meta.mjs';
import { providerConfig, activationMessage } from './provider-config.mjs';
import {
  randomSecret,
  digest,
  passwordHash,
  secureEqual,
  encrypt,
  decrypt,
} from './security.mjs';
import { manageAccounts, validatedPassword, writeAuditInTx } from './accounts';
import { socialCapabilities, socialScopes } from './social-policy.mjs';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const database = (): Firestore => getFirestoreDb();
const runtime = () => getRuntimeConfig();
const time = () => new Date().toISOString();

const responseHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...responseHeaders, ...headers } });

const tokenFromCookie = (r: Request) =>
  (r.headers.get('cookie') || '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('vb_session='))
    ?.slice(11) || '';

const origin = (r: Request) => {
  const configured = runtime().APP_ORIGIN;
  if (configured) return configured;
  const host =
    r.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    r.headers.get('host')?.trim();
  const proto = r.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  if (host) {
    return `${proto || (new URL(r.url).protocol === 'https:' ? 'https' : 'http')}://${host}`;
  }
  return new URL(r.url).origin;
};

export const isTrustedOrigin = (r: Request) => {
  const reqOrigin = r.headers.get('origin');
  if (!reqOrigin) return false;
  const allowed = new Set([origin(r), new URL(r.url).origin]);
  const host =
    r.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    r.headers.get('host')?.trim();
  if (host) {
    allowed.add(`https://${host}`);
    allowed.add(`http://${host}`);
  }
  return allowed.has(reqOrigin);
};

const isHttpsRequest = (r: Request) =>
  origin(r).startsWith('https://') ||
  r.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https' ||
  r.headers.get('origin')?.startsWith('https://') ||
  false;

const redirectUri = (r: Request) => new URL('/api/facebook/callback', origin(r)).href;
const redirectHome = (r: Request, result: string) =>
  new Response(null, {
    status: 303,
    headers: {
      location: new URL(`/?facebook=${result}`, origin(r)).href,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });

export const secretKey = () => runtime().HUB_ENCRYPTION_KEY || '';

async function currentUser(r: Request) {
  const token = tokenFromCookie(r);
  if (!token) return null;
  const db = database();
  const tokenHash = await digest(token);
  const sessionSnap = await db.collection(COLLECTIONS.sessions).doc(tokenHash).get();
  if (!sessionSnap.exists) return null;
  const session = sessionSnap.data() as Row;
  if (Number(session.expires || 0) <= Date.now()) {
    return null;
  }
  const userSnap = await db.collection(COLLECTIONS.users).doc(String(session.user_id || '')).get();
  if (!userSnap.exists) return null;
  const user = userSnap.data() as Row;
  if (
    !user.active ||
    user.deleted_at ||
    Number(user.session_version ?? 0) !== Number(session.version ?? 0)
  ) {
    return null;
  }
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    owner: user.owner,
    active: user.active,
    must_change_password: user.must_change_password,
    last_login: user.last_login,
  };
}

export async function signedIn(r: Request, allowPasswordChange = false) {
  const user = await currentUser(r);
  if (!user) throw new HubError('Vui lòng đăng nhập vào webapp.', 401);
  if (user.must_change_password && !allowPasswordChange) {
    throw new HubError('Vui lòng đổi mật khẩu tạm trước khi sử dụng.', 428);
  }
  return user;
}

async function owner(r: Request) {
  const user = await signedIn(r);
  if (!user.owner) {
    throw new HubError('Chỉ chủ hệ thống được quản lý kết nối Facebook.', 403);
  }
  return user;
}

export async function config() {
  if (!/^[0-9a-f]{64}$/i.test(secretKey())) throw new HubError(activationMessage, 503);
  const hosted = providerConfig(runtime());
  if (hosted) return hosted;
  const settingsSnap = await database().collection(COLLECTIONS.settings).doc('main').get();
  if (!settingsSnap.exists) throw new HubError(activationMessage, 503);
  const row = settingsSnap.data() as Row;
  try {
    const legacy = providerConfig({
      META_APP_ID: row.app_id,
      META_APP_SECRET: await decrypt(row.app_secret, secretKey()),
      META_GRAPH_VERSION: row.graph_version,
      META_CONFIG_ID: row.config_id,
    });
    if (!legacy) throw new HubError(activationMessage, 503);
    return legacy;
  } catch {
    throw new HubError(activationMessage, 503);
  }
}

async function authLimit(r: Request, username: string, purpose: string) {
  const ip =
    r.headers.get('cf-connecting-ip') ||
    r.headers.get('x-real-ip') ||
    r.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const db = database();
  const keys = [
    await digest(`${purpose}|${username}|${ip}`),
    await digest(`${purpose}|ip|${ip}`),
  ];
  const snaps = await db.getAll(
    db.collection(COLLECTIONS.attempts).doc(keys[0]),
    db.collection(COLLECTIONS.attempts).doc(keys[1])
  );
  if (
    snaps.some((snap, i) => {
      if (!snap.exists) return false;
      const row = snap.data() as Row;
      return row.expires > Date.now() && row.count >= (i === 0 ? 5 : 30);
    })
  ) {
    throw new HubError('Đã thử quá nhiều lần. Vui lòng đợi 15 phút.', 429);
  }
  return keys;
}

async function failedAuth(keys: string[]) {
  const db = database();
  const now = Date.now();
  const nextExpiry = now + 900000;
  await db.runTransaction(async (tx) => {
    const refs = keys.map((k) => db.collection(COLLECTIONS.attempts).doc(k));
    const snaps = await tx.getAll(...refs);
    snaps.forEach((snap, idx) => {
      const existing = snap.exists ? (snap.data() as Row) : null;
      const nextCount = existing && existing.expires > now ? Number(existing.count || 0) + 1 : 1;
      tx.set(refs[idx], { id: keys[idx], count: nextCount, expires: nextExpiry });
    });
  });
}

async function newSession(r: Request, userId: string, sessionVersion?: number) {
  const db = database();
  const token = randomSecret();
  const tokenHash = await digest(token);
  const now = Date.now();
  const userRef = db.collection(COLLECTIONS.users).doc(userId);
  let version = sessionVersion;
  if (version === undefined) {
    const userSnap = await userRef.get();
    version = Number(userSnap.data()?.session_version ?? 0);
  }

  const batch = db.batch();
  batch.update(userRef, { last_login: time() });
  batch.set(db.collection(COLLECTIONS.sessions).doc(tokenHash), {
    hash: tokenHash,
    user_id: userId,
    expires: now + 604800000,
    version,
  });
  await batch.commit();

  return json({ ok: true }, 200, {
    'set-cookie': `vb_session=${token}; HttpOnly; Path=/; Max-Age=604800${
      isHttpsRequest(r) ? '; SameSite=None; Secure' : '; SameSite=Lax'
    }`,
  });
}

export async function state(r: Request) {
  const db = database();
  let workspaceSnap;
  try {
    workspaceSnap = await db.collection(COLLECTIONS.workspace).doc('main').get();
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    if (
      msg.includes('Could not load the default credentials') ||
      msg.includes('DefaultCredentials') ||
      msg.includes('credential') ||
      msg.includes('Application Default Credentials') ||
      msg.includes('auth')
    ) {
      throw new HubError(
        'Firebase chưa được cấu hình hoặc thiếu chứng thực hợp lệ (Credentials). Vui lòng cấu hình FIREBASE_SERVICE_ACCOUNT_KEY hoặc các biến môi trường Firebase.',
        503
      );
    }
    throw error;
  }
  const initialized = workspaceSnap.exists;
  const user = await currentUser(r);
  if (!user) {
    return json({
      initialized,
      user: null,
      ...(initialized ? {} : { bootstrapReady: isBootstrapConfigured() }),
    });
  }
  if (user.must_change_password) {
    return json({ initialized, user, pages: [], connections: [] });
  }

  if (!user.owner) {
    const accessSnap = await db
      .collection(COLLECTIONS.pageAccess)
      .where('user_id', '==', user.id)
      .get();
    if (accessSnap.empty) {
      return json({ initialized, user, pages: [], connections: [] });
    }
    const grants = accessSnap.docs.map((d) => d.data() as Row);
    const pageSnaps = await db.getAll(
      ...grants.map((g) => db.collection(COLLECTIONS.pages).doc(g.page_id))
    );
    const existingPages = pageSnaps.filter((s) => s.exists).map((s) => s.data() as Row);
    const connIds = [...new Set(existingPages.map((p) => p.connection_id).filter(Boolean))];
    const connSnaps = connIds.length
      ? await db.getAll(...connIds.map((id) => db.collection(COLLECTIONS.connections).doc(id)))
      : [];
    const connMap = new Map(
      connSnaps.filter((s) => s.exists).map((s) => [s.id, s.data() as Row])
    );
    const grantMap = new Map(grants.map((g) => [g.page_id, g]));

    const pages = existingPages
      .map((p) => {
        const conn = connMap.get(p.connection_id);
        const grant = grantMap.get(p.id);
        const cap = socialCapabilities({
          ...p,
          scopes: conn?.scopes ?? '[]',
          connection_status: conn?.status ?? 'disconnected',
        });
        return {
          id: p.id,
          name: p.name,
          branch: p.branch,
          status: p.status,
          last_sync: p.last_sync,
          page_role: grant?.role,
          can_publish: grant?.can_publish ?? 0,
          can_message: grant?.can_message ?? 0,
          social: cap,
        };
      })
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));

    return json({ initialized, user, pages, connections: [] });
  }

  const [connSnap, pagesSnap, usersSnap, grantsSnap, auditSnap] = await Promise.all([
    db.collection(COLLECTIONS.connections).orderBy('name').get(),
    db.collection(COLLECTIONS.pages).orderBy('name').get(),
    db.collection(COLLECTIONS.users).get(),
    db.collection(COLLECTIONS.pageAccess).get(),
    db.collection(COLLECTIONS.auditLog).orderBy('created', 'desc').limit(30).get(),
  ]);

  const connections = connSnap.docs.map((d) => {
    const c = d.data() as Row;
    return {
      id: c.id,
      facebook_user_id: c.facebook_user_id,
      name: c.name,
      expires: c.expires ?? null,
      status: c.status,
      last_sync: c.last_sync,
      scopes: c.scopes,
      last_error: c.last_error ?? null,
    };
  });
  const connMap = new Map(connections.map((c) => [c.id, c]));

  const pages = pagesSnap.docs.map((d) => {
    const p = d.data() as Row;
    const conn = connMap.get(p.connection_id);
    const { token, ...rest } = p;
    return {
      ...rest,
      can_publish: 1,
      can_message: 1,
      social: socialCapabilities({
        ...p,
        token,
        scopes: conn?.scopes ?? '[]',
        connection_status: conn?.status ?? 'disconnected',
      }),
    };
  });

  const users = usersSnap.docs
    .map((d) => {
      const u = d.data() as Row;
      return {
        id: u.id,
        name: u.name,
        username: u.username,
        owner: u.owner,
        active: u.active,
        must_change_password: u.must_change_password,
        created: u.created,
        last_login: u.last_login ?? null,
        deleted_at: u.deleted_at ?? null,
      };
    })
    .sort(
      (a, b) =>
        Number(b.owner || 0) - Number(a.owner || 0) ||
        String(a.name).localeCompare(String(b.name))
    );

  const grants = grantsSnap.docs.map((d) => {
    const g = d.data() as Row;
    return {
      user_id: g.user_id,
      page_id: g.page_id,
      role: g.role,
      can_publish: g.can_publish,
      can_message: g.can_message,
      updated: g.updated,
    };
  });

  const audit = auditSnap.docs.map((d) => {
    const a = d.data() as Row;
    return {
      id: a.id,
      actor_name: a.actor_name,
      action: a.action,
      subject: a.subject,
      detail: a.detail ?? '',
      created: a.created,
    };
  });

  let configured = false;
  try {
    configured = !!(await config());
  } catch {
    /* Only activation status is public. */
  }
  return json({ initialized, user, connections, pages, users, grants, audit, configured });
}

export async function mutate(r: Request) {
  if (!isTrustedOrigin(r)) throw new HubError('Yêu cầu không hợp lệ.', 403);
  if (Number(r.headers.get('content-length') || 0) > 20000) {
    throw new HubError('Yêu cầu quá lớn.', 413);
  }
  const raw = await r.text();
  if (raw.length > 20000) throw new HubError('Yêu cầu quá lớn.', 413);
  let body: Row;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HubError('Nội dung yêu cầu chưa hợp lệ.');
  }
  if (!body || typeof body !== 'object') {
    throw new HubError('Nội dung yêu cầu chưa hợp lệ.');
  }

  const db = database();

  if (body.action === 'setup') {
    const limits = await authLimit(r, 'bootstrap', 'setup');
    const wsSnap = await db.collection(COLLECTIONS.workspace).doc('main').get();
    if (wsSnap.exists) {
      throw new HubError('Tài khoản chủ đã được tạo. Vui lòng đăng nhập.', 409);
    }
    try {
      await verifyBootstrapSecret(body.setupSecret);
    } catch (error) {
      if (error instanceof HubError && error.status === 403) await failedAuth(limits);
      throw error;
    }
    const name = String(body.name || '').trim().slice(0, 80);
    const username = String(body.username || '').trim().toLowerCase();
    if (!name || !/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(username)) {
      throw new HubError(
        'Nhập họ tên và tên đăng nhập từ 3 ký tự, dùng chữ không dấu hoặc số.'
      );
    }
    if (
      typeof body.password !== 'string' ||
      body.password.length < 12 ||
      body.password.length > 128
    ) {
      throw new HubError('Mật khẩu cần từ 12 đến 128 ký tự.');
    }

    const id = crypto.randomUUID();
    const salt = randomSecret();
    const hash = await passwordHash(body.password, salt);
    const createdAt = time();

    await db.runTransaction(async (tx) => {
      const wsRef = db.collection(COLLECTIONS.workspace).doc('main');
      const usernameRef = db.collection(COLLECTIONS.usernames).doc(username);
      const [currentWs, currentUsername] = await Promise.all([
        tx.get(wsRef),
        tx.get(usernameRef),
      ]);
      if (currentWs.exists || currentUsername.exists) {
        throw new HubError(
          'Không gian đã được thiết lập hoặc tên đăng nhập đã tồn tại. Vui lòng tải lại.',
          409
        );
      }

      tx.create(wsRef, {
        id: 'main',
        platform_owner: 'owner-bootstrap',
        created: createdAt,
      });
      tx.create(db.collection(COLLECTIONS.users).doc(id), {
        id,
        name,
        username,
        salt,
        password_hash: hash,
        owner: 1,
        active: 1,
        must_change_password: 0,
        created: createdAt,
        last_login: null,
        deleted_at: null,
        session_version: 1,
      });
      tx.create(usernameRef, { userId: id, deletedAt: null });
      tx.delete(db.collection(COLLECTIONS.attempts).doc(limits[0]));
    });

    return newSession(r, id, 1);
  }

  if (body.action === 'login') {
    const username = String(body.username || '').trim().toLowerCase().slice(0, 64);
    const limits = await authLimit(r, username, 'login');
    const userSnap = await db
      .collection(COLLECTIONS.users)
      .where('username', '==', username)
      .limit(1)
      .get();
    const user = userSnap.empty ? null : (userSnap.docs[0].data() as Row);
    const hash = await passwordHash(
      String(body.password || '').slice(0, 128),
      user?.salt || 'invalid-login-salt'
    );
    if (
      !user ||
      !user.active ||
      user.deleted_at ||
      typeof body.password !== 'string' ||
      body.password.length > 128 ||
      !secureEqual(hash, user.password_hash)
    ) {
      await failedAuth(limits);
      throw new HubError('Tên đăng nhập hoặc mật khẩu chưa đúng.', 401);
    }
    await db.collection(COLLECTIONS.attempts).doc(limits[0]).delete().catch(() => {});
    return newSession(r, user.id, Number(user.session_version ?? 0));
  }

  const actor = await signedIn(r, true);

  if (body.action === 'logout') {
    const token = tokenFromCookie(r);
    if (token) {
      await db
        .collection(COLLECTIONS.sessions)
        .doc(await digest(token))
        .delete()
        .catch(() => {});
    }
    return json({ ok: true }, 200, {
      'set-cookie': `vb_session=; HttpOnly; Path=/; Max-Age=0${
        isHttpsRequest(r) ? '; SameSite=None; Secure' : '; SameSite=Lax'
      }`,
    });
  }

  if (body.action === 'changePassword') {
    const password = validatedPassword(body.newPassword);
    const limits = await authLimit(r, actor.username, 'password');
    const userRef = db.collection(COLLECTIONS.users).doc(actor.id);
    const credSnap = await userRef.get();
    const credentials = credSnap.exists ? (credSnap.data() as Row) : null;
    if (
      !credentials ||
      typeof body.currentPassword !== 'string' ||
      body.currentPassword.length > 128 ||
      !secureEqual(
        await passwordHash(
          String(body.currentPassword || '').slice(0, 128),
          credentials.salt
        ),
        credentials.password_hash
      )
    ) {
      await failedAuth(limits);
      throw new HubError('Mật khẩu hiện tại chưa đúng.', 403);
    }
    if (
      secureEqual(
        await passwordHash(password, credentials.salt),
        credentials.password_hash
      )
    ) {
      throw new HubError('Chọn mật khẩu mới khác mật khẩu hiện tại.');
    }

    const salt = randomSecret();
    const nextHash = await passwordHash(password, salt);
    let nextVersion = 1;

    await db.runTransaction(async (tx) => {
      const [uSnap, sessSnaps] = await Promise.all([
        tx.get(userRef),
        tx.get(
          db.collection(COLLECTIONS.sessions).where('user_id', '==', actor.id).limit(100)
        ),
      ]);
      const current = uSnap.data() as Row;
      nextVersion = Number(current.session_version || 1) + 1;
      tx.update(userRef, {
        salt,
        password_hash: nextHash,
        must_change_password: 0,
        session_version: nextVersion,
      });
      for (const s of sessSnaps.docs) tx.delete(s.ref);
      writeAuditInTx(db, tx, actor, 'Đổi mật khẩu', actor.username);
      tx.delete(db.collection(COLLECTIONS.attempts).doc(limits[0]));
    });

    return newSession(r, actor.id, nextVersion);
  }

  if (actor.must_change_password) {
    throw new HubError('Vui lòng đổi mật khẩu tạm trước khi sử dụng.', 428);
  }

  if (body.action === 'setBranch') {
    if (
      typeof body.id !== 'string' ||
      !/^\d+$/.test(body.id) ||
      typeof body.branch !== 'string' ||
      body.branch.trim().length > 80
    ) {
      throw new HubError('Tên cơ sở tối đa 80 ký tự.');
    }
    const pageRef = db.collection(COLLECTIONS.pages).doc(body.id);
    const branch = body.branch.trim();
    await db.runTransaction(async (tx) => {
      const [pageSnap, accessSnap] = await Promise.all([
        tx.get(pageRef),
        actor.owner
          ? Promise.resolve(null)
          : tx.get(
              db
                .collection(COLLECTIONS.pageAccess)
                .doc(pageAccessDocId(actor.id, body.id))
            ),
      ]);
      if (
        !pageSnap.exists ||
        (!actor.owner && (!accessSnap?.exists || accessSnap.data()?.role !== 'manager'))
      ) {
        throw new HubError(
          'Không có quyền quản lý Page này hoặc Page không tồn tại.',
          403
        );
      }
      tx.update(pageRef, { branch });
      writeAuditInTx(db, tx, actor, 'Cập nhật cơ sở Page', body.id, branch);
    });
    return json({ ok: true });
  }

  if (!actor.owner) throw new HubError('Chỉ admin được thực hiện thao tác này.', 403);

  const accountResult = await manageAccounts(db, actor, body);
  if (accountResult) return json(accountResult);

  if (body.action === 'saveSelection') {
    if (
      !Array.isArray(body.ids) ||
      body.ids.length > 10000 ||
      body.ids.some((id: unknown) => typeof id !== 'string' || !/^\d+$/.test(id))
    ) {
      throw new HubError('Danh sách Page chưa hợp lệ.');
    }
    const desiredIds = [...new Set<string>(body.ids)];
    const [selectedSnap, targetSnaps] = await Promise.all([
      db.collection(COLLECTIONS.pages).where('selected', '==', 1).get(),
      desiredIds.length
        ? db.getAll(...desiredIds.map((id) => db.collection(COLLECTIONS.pages).doc(id)))
        : Promise.resolve([]),
    ]);
    if (
      targetSnaps.some(
        (snap) => !snap.exists || snap.data()?.status !== 'available'
      )
    ) {
      throw new HubError(
        'Có Page không còn quyền truy cập. Vui lòng tải lại danh sách.',
        409
      );
    }

    const desiredSet = new Set(desiredIds);
    const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
    for (const snap of selectedSnap.docs) {
      if (!desiredSet.has(snap.id)) {
        ops.push((batch) => batch.update(snap.ref, { selected: 0 }));
      }
    }
    for (const snap of targetSnaps) {
      if (snap.data()?.selected !== 1) {
        ops.push((batch) => batch.update(snap.ref, { selected: 1 }));
      }
    }
    await commitBatches(db, ops);
    return json({ ok: true });
  }

  if (body.action === 'refresh') {
    const c = await config();
    const connSnap = await db.collection(COLLECTIONS.connections).get();
    const connections = connSnap.docs
      .map((d) => d.data() as Row)
      .filter((conn) => conn.status !== 'disconnected');

    const results = [];
    for (const connection of connections) {
      try {
        const token = await decrypt(connection.user_token, secretKey());
        const pages = await listManagedPages(c.graphVersion, token);
        await storeCatalog(connection.id, pages);
        await db.collection(COLLECTIONS.connections).doc(connection.id).update({
          status: 'connected',
          last_sync: time(),
          last_error: null,
        });
        results.push({ name: connection.name, ok: true, count: pages.length });
      } catch (error: unknown) {
        const e = error as HubError;
        const message =
          e instanceof HubError ? e.message : 'Chưa cập nhật được danh sách Page.';
        await db.collection(COLLECTIONS.connections).doc(connection.id).update({
          status: 'error',
          last_error: message,
        });
        if (e.kind === 'token' || e.kind === 'permission') {
          const pagesSnap = await db
            .collection(COLLECTIONS.pages)
            .where('connection_id', '==', connection.id)
            .get();
          await commitBatches(
            db,
            pagesSnap.docs.map((snap) => (b: FirebaseFirestore.WriteBatch) =>
              b.update(snap.ref, { status: 'unavailable' })
            )
          );
        }
        results.push({ name: connection.name, ok: false, error: message });
      }
    }
    return json({ ok: true, results });
  }

  if (body.action === 'disconnect') {
    if (typeof body.id !== 'string' || !body.id) {
      throw new HubError('Kết nối chưa hợp lệ.');
    }
    const connRef = db.collection(COLLECTIONS.connections).doc(body.id);
    const pagesSnap = await db
      .collection(COLLECTIONS.pages)
      .where('connection_id', '==', body.id)
      .get();

    const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [
      (b) =>
        b.update(connRef, {
          user_token: '',
          status: 'disconnected',
          last_error: null,
        }),
      ...pagesSnap.docs.map(
        (snap) => (b: FirebaseFirestore.WriteBatch) =>
          b.update(snap.ref, { token: null, status: 'unavailable' })
      ),
    ];
    await commitBatches(db, ops);
    return json({ ok: true });
  }

  throw new HubError('Thao tác chưa được hỗ trợ.', 404);
}

async function storeCatalog(
  connectionId: string,
  entries: { id: string; name: string; tasks: string[]; token: string | null }[]
) {
  const db = database();
  const syncedAt = time();
  const existingConnPages = await db
    .collection(COLLECTIONS.pages)
    .where('connection_id', '==', connectionId)
    .get();
  const existingMap = new Map(existingConnPages.docs.map((d) => [d.id, d.data() as Row]));

  // Also fetch any entry IDs that might currently be attached to another connection_id
  const entryIds = entries.map((e) => e.id);
  const targetSnaps = entryIds.length
    ? await db.getAll(...entryIds.map((id) => db.collection(COLLECTIONS.pages).doc(id)))
    : [];
  const allExisting = new Map(existingMap);
  for (const s of targetSnaps) {
    if (s.exists) allExisting.set(s.id, s.data() as Row);
  }

  const entrySet = new Set(entryIds);
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];

  for (const snap of existingConnPages.docs) {
    if (!entrySet.has(snap.id)) {
      ops.push((b) => b.update(snap.ref, { status: 'unavailable' }));
    }
  }

  for (const page of entries) {
    const token = page.token ? await encrypt(page.token, secretKey()) : null;
    const prev = allExisting.get(page.id);
    const ref = db.collection(COLLECTIONS.pages).doc(page.id);
    ops.push((b) =>
      b.set(ref, {
        id: page.id,
        connection_id: connectionId,
        name: page.name,
        tasks: JSON.stringify(page.tasks),
        token,
        selected: prev ? Number(prev.selected || 0) : 0,
        branch: prev ? String(prev.branch || '') : '',
        status: 'available',
        last_sync: syncedAt,
      })
    );
  }

  await commitBatches(db, ops);
}

export async function connect(r: Request) {
  await owner(r);
  const c = await config();
  const stateToken = randomSecret();
  const db = database();
  const now = Date.now();

  const expiredSnap = await db
    .collection(COLLECTIONS.oauth)
    .where('expires', '<', now)
    .limit(10)
    .get();
  const hashedState = await digest(stateToken);
  const batch = db.batch();
  for (const snap of expiredSnap.docs) batch.delete(snap.ref);
  batch.set(db.collection(COLLECTIONS.oauth).doc(hashedState), {
    state: hashedState,
    session: await digest(tokenFromCookie(r)),
    expires: now + 600000,
  });
  await batch.commit();

  const params = new URLSearchParams({
    client_id: c.appId,
    redirect_uri: redirectUri(r),
    state: stateToken,
    response_type: 'code',
  });
  const social = new URL(r.url).searchParams.get('features') === 'social';
  if (c.configId) params.set('config_id', c.configId);
  else params.set('scope', social ? socialScopes.join(',') : 'pages_show_list,business_management');
  if (social) params.set('auth_type', 'rerequest');

  return new Response(null, {
    status: 302,
    headers: {
      location: `https://www.facebook.com/${c.graphVersion}/dialog/oauth?${params}`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}

export async function callback(r: Request) {
  await owner(r);
  const db = database();
  const url = new URL(r.url);
  const stateToken = url.searchParams.get('state') || '';
  const stateHash = await digest(stateToken);
  const sessionHash = await digest(tokenFromCookie(r));
  const now = Date.now();

  const claimed = await db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.oauth).doc(stateHash);
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const data = snap.data() as Row;
    if (data.session !== sessionHash || Number(data.expires || 0) <= now) {
      return false;
    }
    tx.delete(ref);
    return true;
  });

  if (!claimed) {
    throw new HubError(
      'Phiên kết nối đã hết hạn hoặc không hợp lệ. Hãy bắt đầu lại từ webapp.',
      403
    );
  }
  if (url.searchParams.has('error')) return redirectHome(r, 'cancelled');
  const code = url.searchParams.get('code');
  if (!code) throw new HubError('Facebook chưa trả mã đăng nhập.');

  const c = await config();
  const grant = await exchangeCode(c, code, redirectUri(r));
  const [profile, permissions, catalog] = await Promise.all([
    metaRequest(c.graphVersion, 'me?fields=id,name', grant.token),
    metaRequest(c.graphVersion, 'me/permissions', grant.token),
    listManagedPages(c.graphVersion, grant.token),
  ]);
  if (!/^\d+$/.test(profile.id || '')) {
    throw new HubError(
      'Cấu hình Meta cần cấp User Access Token cho người đăng nhập.',
      422
    );
  }
  const scopes = (permissions.data || [])
    .filter((p: Row) => p.status === 'granted')
    .map((p: Row) => p.permission);
  if (!scopes.includes('pages_show_list')) {
    throw new HubError(
      'Chưa được cấp quyền pages_show_list. Kiểm tra cấu hình hoặc chọn lại quyền trên Facebook.',
      403
    );
  }

  const encryptedToken = await encrypt(grant.token, secretKey());
  const syncedAt = time();
  const id = await db.runTransaction(async (tx) => {
    const fbRef = db.collection(COLLECTIONS.fbUsers).doc(String(profile.id));
    const fbSnap = await tx.get(fbRef);
    const connId = fbSnap.exists
      ? String(fbSnap.data()?.connectionId)
      : crypto.randomUUID();
    const connRef = db.collection(COLLECTIONS.connections).doc(connId);

    tx.set(fbRef, { connectionId: connId });
    tx.set(connRef, {
      id: connId,
      facebook_user_id: String(profile.id),
      name: String(profile.name || 'Tài khoản Facebook'),
      user_token: encryptedToken,
      expires: grant.expires ?? null,
      status: 'syncing',
      last_sync: syncedAt,
      scopes: JSON.stringify(scopes),
      last_error: null,
    });
    return connId;
  });

  await storeCatalog(id, catalog);
  await db.collection(COLLECTIONS.connections).doc(id).update({ status: 'connected' });
  return redirectHome(r, catalog.length ? 'connected' : 'empty');
}

export function errorResponse(error: unknown) {
  if (!(error instanceof HubError)) {
    const msg = error instanceof Error ? error.message : String(error);
    if (
      msg.includes('Could not load the default credentials') ||
      msg.includes('DefaultCredentials') ||
      msg.includes('credential') ||
      msg.includes('Application Default Credentials')
    ) {
      return json(
        {
          error:
            'Firebase chưa được cấu hình hoặc thiếu chứng thực hợp lệ (Credentials). Vui lòng cấu hình FIREBASE_SERVICE_ACCOUNT_KEY hoặc các biến môi trường Firebase.',
        },
        503
      );
    }
    console.error('[hub_error]', error);
  }
  return error instanceof HubError
    ? json({ error: error.message }, error.status)
    : json(
        {
          error:
            'Chưa xử lý được yêu cầu. Vui lòng tải lại hoặc kiểm tra cấu hình máy chủ.',
        },
        500
      );
}

export function callbackError(r: Request, error: unknown) {
  const url = new URL('/', origin(r));
  url.searchParams.set('facebook', 'error');
  url.searchParams.set(
    'reason',
    error instanceof HubError
      ? error.message
      : 'Chưa hoàn tất được kết nối Facebook. Vui lòng thử lại.'
  );
  return new Response(null, {
    status: 303,
    headers: {
      location: url.href,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}
