import { getDatabase } from './platform/db';
import { getRuntimeConfig } from './platform/config';
import { isBootstrapConfigured, verifyBootstrapSecret } from './platform/bootstrap';
import { HubError, listManagedPages, metaRequest, exchangeCode } from './meta.mjs';
import { providerConfig, activationMessage } from './provider-config.mjs';
import { randomSecret, digest, passwordHash, secureEqual, encrypt, decrypt } from './security.mjs';
import { manageAccounts, validatedPassword, auditStatement } from './accounts';
import { socialCapabilities, socialScopes } from './social-policy.mjs';

type Row = Record<string, any>;
export const database = () => getDatabase();
const runtime = () => getRuntimeConfig();
const time = () => new Date().toISOString();
const responseHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { ...responseHeaders, ...headers } });
const tokenFromCookie = (r: Request) => (r.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith('vb_session='))?.slice(11) || '';
const origin = (r: Request) => {
  const configured = runtime().APP_ORIGIN;
  if (configured) return configured;
  const host = r.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || r.headers.get('host')?.trim();
  const proto = r.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  if (host) return `${proto || (new URL(r.url).protocol === 'https:' ? 'https' : 'http')}://${host}`;
  return new URL(r.url).origin;
};
export const isTrustedOrigin = (r: Request) => {
  const reqOrigin = r.headers.get('origin');
  if (!reqOrigin) return false;
  const allowed = new Set([origin(r), new URL(r.url).origin]);
  const host = r.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || r.headers.get('host')?.trim();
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
const redirectHome = (r: Request, result: string) => new Response(null, { status: 303, headers: { location: new URL(`/?facebook=${result}`, origin(r)).href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
export const secretKey = () => runtime().HUB_ENCRYPTION_KEY || '';

async function currentUser(r: Request) {
  const token = tokenFromCookie(r); if (!token) return null;
  return database().prepare('SELECT u.id,u.name,u.username,u.owner,u.active,u.must_change_password,u.last_login FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.hash=? AND s.expires>? AND u.active=1 AND u.deleted_at IS NULL').bind(await digest(token), Date.now()).first<Row>();
}
export async function signedIn(r: Request, allowPasswordChange = false) {
  const user = await currentUser(r);
  if (!user) throw new HubError('Vui lòng đăng nhập vào webapp.', 401);
  if (user.must_change_password && !allowPasswordChange) throw new HubError('Vui lòng đổi mật khẩu tạm trước khi sử dụng.', 428);
  return user;
}
async function owner(r: Request) {
  const user = await signedIn(r);
  if (!user.owner) throw new HubError('Chỉ chủ hệ thống được quản lý kết nối Facebook.', 403);
  return user;
}
export async function config() {
  if (!/^[0-9a-f]{64}$/i.test(secretKey())) throw new HubError(activationMessage, 503);
  const hosted = providerConfig(runtime());
  if (hosted) return hosted;
  // Preserve existing encrypted configuration from v1 without exposing a setter.
  const row = await database().prepare("SELECT * FROM settings WHERE id='main'").first<Row>();
  if (!row) throw new HubError(activationMessage, 503);
  try {
    const legacy = providerConfig({ META_APP_ID: row.app_id, META_APP_SECRET: await decrypt(row.app_secret, secretKey()), META_GRAPH_VERSION: row.graph_version, META_CONFIG_ID: row.config_id });
    if (!legacy) throw new HubError(activationMessage, 503);
    return legacy;
  } catch { throw new HubError(activationMessage, 503); }
}
async function authLimit(r: Request, username: string, purpose: string) {
  const ip =
    r.headers.get('cf-connecting-ip') ||
    r.headers.get('x-real-ip') ||
    r.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const keys = [await digest(`${purpose}|${username}|${ip}`), await digest(`${purpose}|ip|${ip}`)];
  const rows = await Promise.all(keys.map(id => database().prepare('SELECT count,expires FROM attempts WHERE id=?').bind(id).first<Row>()));
  if (rows.some((row, i) => row && row.expires > Date.now() && row.count >= (i === 0 ? 5 : 30))) throw new HubError('Đã thử quá nhiều lần. Vui lòng đợi 15 phút.', 429);
  return keys;
}
async function failedAuth(keys: string[]) {
  await database().batch(keys.map(key => database().prepare('INSERT INTO attempts (id,count,expires) VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET count=CASE WHEN expires>? THEN count+1 ELSE 1 END,expires=?').bind(key, Date.now() + 900000, Date.now(), Date.now() + 900000)));
}
async function newSession(r: Request, userId: string) {
  const token = randomSecret();
  await database().prepare('UPDATE users SET last_login=? WHERE id=?').bind(time(), userId).run();
  await database().prepare('DELETE FROM sessions WHERE expires<?').bind(Date.now()).run();
  await database().prepare('INSERT INTO sessions (hash,user_id,expires) VALUES (?,?,?)').bind(await digest(token), userId, Date.now() + 604800000).run();
  return json({ ok: true }, 200, { 'set-cookie': `vb_session=${token}; HttpOnly; Path=/; Max-Age=604800${isHttpsRequest(r) ? '; SameSite=None; Secure' : '; SameSite=Lax'}` });
}

export async function state(r: Request) {
  const initialized = !!await database().prepare("SELECT id FROM workspace WHERE id='main'").first();
  const user = await currentUser(r);
  if (!user) return json({ initialized, user: null, ...(initialized ? {} : { bootstrapReady: isBootstrapConfigured() }) });
  if (user.must_change_password) return json({ initialized, user, pages: [], connections: [] });
  if (!user.owner) {
    const pages = await database().prepare('SELECT p.id,p.name,p.branch,p.status,p.last_sync,p.tasks,p.token,c.scopes,c.status AS connection_status,a.role AS page_role,a.can_publish,a.can_message FROM pages p JOIN page_access a ON a.page_id=p.id JOIN connections c ON c.id=p.connection_id WHERE a.user_id=? ORDER BY p.name').bind(user.id).all<Row>();
    return json({ initialized, user, pages: pages.results.map(p => ({ id: p.id, name: p.name, branch: p.branch, status: p.status, last_sync: p.last_sync, page_role: p.page_role, can_publish: p.can_publish, can_message: p.can_message, social: socialCapabilities(p) })), connections: [] });
  }
  const [connections, pages, users, grants, audit] = await Promise.all([
    database().prepare('SELECT id,facebook_user_id,name,expires,status,last_sync,scopes,last_error FROM connections ORDER BY name').all(),
    database().prepare('SELECT p.id,p.connection_id,p.name,p.tasks,p.selected,p.branch,p.status,p.last_sync,p.token,c.scopes,c.status AS connection_status FROM pages p JOIN connections c ON c.id=p.connection_id ORDER BY p.name').all<Row>(),
    database().prepare('SELECT id,name,username,owner,active,must_change_password,created,last_login,deleted_at FROM users ORDER BY owner DESC,name').all(),
    database().prepare('SELECT user_id,page_id,role,can_publish,can_message,updated FROM page_access').all(),
    database().prepare('SELECT id,actor_name,action,subject,detail,created FROM audit_log ORDER BY created DESC LIMIT 30').all(),
  ]);
  let configured = false;
  try { configured = !!await config(); } catch { /* Only activation status is public. */ }
  return json({ initialized, user, connections: connections.results, pages: pages.results.map(({ token, scopes, connection_status, ...p }) => ({ ...p, can_publish: 1, can_message: 1, social: socialCapabilities({ ...p, token, scopes, connection_status }) })), users: users.results, grants: grants.results, audit: audit.results, configured });
}

export async function mutate(r: Request) {
  if (!isTrustedOrigin(r)) throw new HubError('Yêu cầu không hợp lệ.', 403);
  if (Number(r.headers.get('content-length') || 0) > 20000) throw new HubError('Yêu cầu quá lớn.', 413);
  const raw = await r.text(); if (raw.length > 20000) throw new HubError('Yêu cầu quá lớn.', 413);
  let body: Row; try { body = JSON.parse(raw); } catch { throw new HubError('Nội dung yêu cầu chưa hợp lệ.'); }
  if (!body || typeof body !== 'object') throw new HubError('Nội dung yêu cầu chưa hợp lệ.');
  if (body.action === 'setup') {
    const limits = await authLimit(r, 'bootstrap', 'setup');
    if (await database().prepare("SELECT id FROM workspace WHERE id='main'").first()) throw new HubError('Tài khoản chủ đã được tạo. Vui lòng đăng nhập.', 409);
    try {
      await verifyBootstrapSecret(body.setupSecret);
    } catch (error) {
      if (error instanceof HubError && error.status === 403) await failedAuth(limits);
      throw error;
    }
    const name = String(body.name || '').trim().slice(0, 80);
    const username = String(body.username || '').trim().toLowerCase();
    if (!name || !/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(username)) throw new HubError('Nhập họ tên và tên đăng nhập từ 3 ký tự, dùng chữ không dấu hoặc số.');
    if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) throw new HubError('Mật khẩu cần từ 12 đến 128 ký tự.');
    const id = crypto.randomUUID(), salt = randomSecret();
    const hash = await passwordHash(body.password, salt);
    try {
      await database().batch([
        database().prepare('INSERT INTO workspace (id,platform_owner) VALUES (?,?)').bind('main', 'owner-bootstrap'),
        database().prepare('INSERT INTO users (id,name,username,salt,password_hash,owner,created) VALUES (?,?,?,?,?,1,?)').bind(id, name, username, salt, hash, time()),
        database().prepare('DELETE FROM attempts WHERE id=?').bind(limits[0]),
      ]);
    } catch { throw new HubError('Không gian đã được thiết lập hoặc tên đăng nhập đã tồn tại. Vui lòng tải lại.', 409); }
    return newSession(r, id);
  }
  if (body.action === 'login') {
    const username = String(body.username || '').trim().toLowerCase().slice(0, 64);
    const limits = await authLimit(r, username, 'login');
    const user = await database().prepare('SELECT * FROM users WHERE username=?').bind(username).first<Row>();
    const hash = await passwordHash(String(body.password || '').slice(0, 128), user?.salt || 'invalid-login-salt');
    if (!user || !user.active || user.deleted_at || typeof body.password !== 'string' || body.password.length > 128 || !secureEqual(hash, user.password_hash)) {
      await failedAuth(limits);
      throw new HubError('Tên đăng nhập hoặc mật khẩu chưa đúng.', 401);
    }
    await database().prepare('DELETE FROM attempts WHERE id=?').bind(limits[0]).run();
    return newSession(r, user.id);
  }
  const actor = await signedIn(r, true);
  if (body.action === 'logout') {
    await database().prepare('DELETE FROM sessions WHERE hash=?').bind(await digest(tokenFromCookie(r))).run();
    return json({ ok: true }, 200, { 'set-cookie': `vb_session=; HttpOnly; Path=/; Max-Age=0${isHttpsRequest(r) ? '; SameSite=None; Secure' : '; SameSite=Lax'}` });
  }
  if (body.action === 'changePassword') {
    const password = validatedPassword(body.newPassword);
    const limits = await authLimit(r, actor.username, 'password');
    const credentials = await database().prepare('SELECT salt,password_hash FROM users WHERE id=?').bind(actor.id).first<Row>();
    if (!credentials || typeof body.currentPassword !== 'string' || body.currentPassword.length > 128 || !secureEqual(await passwordHash(String(body.currentPassword || '').slice(0, 128), credentials.salt), credentials.password_hash)) { await failedAuth(limits); throw new HubError('Mật khẩu hiện tại chưa đúng.', 403); }
    if (secureEqual(await passwordHash(password, credentials.salt), credentials.password_hash)) throw new HubError('Chọn mật khẩu mới khác mật khẩu hiện tại.');
    const salt = randomSecret();
    await database().batch([
      database().prepare('UPDATE users SET salt=?,password_hash=?,must_change_password=0 WHERE id=?').bind(salt, await passwordHash(password, salt), actor.id),
      database().prepare('DELETE FROM sessions WHERE user_id=?').bind(actor.id),
      auditStatement(database(), actor, 'Đổi mật khẩu', actor.username),
      database().prepare('DELETE FROM attempts WHERE id=?').bind(limits[0]),
    ]);
    return newSession(r, actor.id);
  }
  if (actor.must_change_password) throw new HubError('Vui lòng đổi mật khẩu tạm trước khi sử dụng.', 428);
  if (body.action === 'setBranch') {
    if (typeof body.id !== 'string' || typeof body.branch !== 'string' || body.branch.trim().length > 80) throw new HubError('Tên cơ sở tối đa 80 ký tự.');
    const page = actor.owner
      ? await database().prepare('SELECT id FROM pages WHERE id=?').bind(body.id).first()
      : await database().prepare("SELECT p.id FROM pages p JOIN page_access a ON a.page_id=p.id WHERE p.id=? AND a.user_id=? AND a.role='manager'").bind(body.id, actor.id).first();
    if (!page) throw new HubError('Không có quyền quản lý Page này hoặc Page không tồn tại.', 403);
    await database().batch([
      database().prepare('UPDATE pages SET branch=? WHERE id=?').bind(body.branch.trim(), body.id),
      auditStatement(database(), actor, 'Cập nhật cơ sở Page', body.id, body.branch.trim()),
    ]);
    return json({ ok: true });
  }
  if (!actor.owner) throw new HubError('Chỉ admin được thực hiện thao tác này.', 403);
  const accountResult = await manageAccounts(database(), actor, body);
  if (accountResult) return json(accountResult);
  if (body.action === 'saveSelection') {
    if (!Array.isArray(body.ids) || body.ids.length > 10000 || body.ids.some((id: unknown) => typeof id !== 'string' || !/^\d+$/.test(id))) throw new HubError('Danh sách Page chưa hợp lệ.');
    const available = (await database().prepare("SELECT id FROM pages WHERE status='available'").all<Row>()).results;
    const allowed = new Set(available.map(p => p.id));
    if (body.ids.some((id: string) => !allowed.has(id))) throw new HubError('Có Page không còn quyền truy cập. Vui lòng tải lại danh sách.', 409);
    const statements = [database().prepare('UPDATE pages SET selected=0')];
    for (const id of new Set(body.ids)) statements.push(database().prepare('UPDATE pages SET selected=1 WHERE id=?').bind(id));
    await database().batch(statements); return json({ ok: true });
  }
  if (body.action === 'refresh') {
    const c = await config();
    const connections = await database().prepare("SELECT * FROM connections WHERE status<>'disconnected'").all<Row>();
    const results = [];
    for (const connection of connections.results) {
      try {
        const token = await decrypt(connection.user_token, secretKey());
        const pages = await listManagedPages(c.graphVersion, token);
        await storeCatalog(connection.id, pages);
        await database().prepare("UPDATE connections SET status='connected',last_sync=?,last_error=NULL WHERE id=?").bind(time(), connection.id).run();
        results.push({ name: connection.name, ok: true, count: pages.length });
      } catch (error: unknown) {
        const e = error as HubError;
        const message = e instanceof HubError ? e.message : 'Chưa cập nhật được danh sách Page.';
        await database().prepare("UPDATE connections SET status='error',last_error=? WHERE id=?").bind(message, connection.id).run();
        if (e.kind === 'token' || e.kind === 'permission') await database().prepare("UPDATE pages SET status='unavailable' WHERE connection_id=?").bind(connection.id).run();
        results.push({ name: connection.name, ok: false, error: message });
      }
    }
    return json({ ok: true, results });
  }
  if (body.action === 'disconnect') {
    if (typeof body.id !== 'string') throw new HubError('Kết nối chưa hợp lệ.');
    await database().batch([
      database().prepare("UPDATE connections SET user_token='',status='disconnected',last_error=NULL WHERE id=?").bind(body.id),
      database().prepare("UPDATE pages SET token=NULL,status='unavailable' WHERE connection_id=?").bind(body.id),
    ]);
    return json({ ok: true });
  }
  throw new HubError('Thao tác chưa được hỗ trợ.', 404);
}

async function storeCatalog(connectionId: string, entries: { id: string; name: string; tasks: string[]; token: string | null }[]) {
  const statements = [database().prepare("UPDATE pages SET status='unavailable' WHERE connection_id=?").bind(connectionId)];
  for (const page of entries) {
    const token = page.token ? await encrypt(page.token, secretKey()) : null;
    statements.push(database().prepare('INSERT INTO pages (id,connection_id,name,tasks,token,selected,branch,status,last_sync) VALUES (?,?,?,?,?,0,?,?,?) ON CONFLICT(id) DO UPDATE SET connection_id=excluded.connection_id,name=excluded.name,tasks=excluded.tasks,token=excluded.token,status=excluded.status,last_sync=excluded.last_sync').bind(page.id, connectionId, page.name, JSON.stringify(page.tasks), token, '', 'available', time()));
  }
  await database().batch(statements);
}

export async function connect(r: Request) {
  await owner(r); const c = await config();
  const state = randomSecret();
  await database().prepare('DELETE FROM oauth WHERE expires<?').bind(Date.now()).run();
  await database().prepare('INSERT INTO oauth (state,session,expires) VALUES (?,?,?)').bind(await digest(state), await digest(tokenFromCookie(r)), Date.now() + 600000).run();
  const params = new URLSearchParams({ client_id: c.appId, redirect_uri: redirectUri(r), state, response_type: 'code' });
  const social = new URL(r.url).searchParams.get('features') === 'social';
  if (c.configId) params.set('config_id', c.configId);
  else params.set('scope', social ? socialScopes.join(',') : 'pages_show_list,business_management');
  if (social) params.set('auth_type', 'rerequest');
  return new Response(null, { status: 302, headers: { location: `https://www.facebook.com/${c.graphVersion}/dialog/oauth?${params}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

export async function callback(r: Request) {
  await owner(r);
  const url = new URL(r.url), state = url.searchParams.get('state') || '';
  const claim = await database().prepare('DELETE FROM oauth WHERE state=? AND session=? AND expires>? RETURNING state').bind(await digest(state), await digest(tokenFromCookie(r)), Date.now()).first();
  if (!claim) throw new HubError('Phiên kết nối đã hết hạn hoặc không hợp lệ. Hãy bắt đầu lại từ webapp.', 403);
  if (url.searchParams.has('error')) return redirectHome(r, 'cancelled');
  const code = url.searchParams.get('code'); if (!code) throw new HubError('Facebook chưa trả mã đăng nhập.');
  const c = await config();
  const grant = await exchangeCode(c, code, redirectUri(r));
  const [profile, permissions, catalog] = await Promise.all([
    metaRequest(c.graphVersion, 'me?fields=id,name', grant.token),
    metaRequest(c.graphVersion, 'me/permissions', grant.token),
    listManagedPages(c.graphVersion, grant.token),
  ]);
  if (!/^\d+$/.test(profile.id || '')) throw new HubError('Cấu hình Meta cần cấp User Access Token cho người đăng nhập.', 422);
  const scopes = (permissions.data || []).filter((p: Row) => p.status === 'granted').map((p: Row) => p.permission);
  if (!scopes.includes('pages_show_list')) throw new HubError('Chưa được cấp quyền pages_show_list. Kiểm tra cấu hình hoặc chọn lại quyền trên Facebook.', 403);
  const existing = await database().prepare('SELECT id FROM connections WHERE facebook_user_id=?').bind(profile.id).first<Row>();
  const id = existing?.id || crypto.randomUUID();
  await database().prepare('INSERT INTO connections (id,facebook_user_id,name,user_token,expires,status,last_sync,scopes,last_error) VALUES (?,?,?,?,?,?,?,?,NULL) ON CONFLICT(facebook_user_id) DO UPDATE SET name=excluded.name,user_token=excluded.user_token,expires=excluded.expires,status=excluded.status,last_sync=excluded.last_sync,scopes=excluded.scopes,last_error=NULL').bind(id, profile.id, String(profile.name || 'Tài khoản Facebook'), await encrypt(grant.token, secretKey()), grant.expires, 'syncing', time(), JSON.stringify(scopes)).run();
  await storeCatalog(id, catalog);
  await database().prepare("UPDATE connections SET status='connected' WHERE id=?").bind(id).run();
  return redirectHome(r, catalog.length ? 'connected' : 'empty');
}

export function errorResponse(error: unknown) {
  if (!(error instanceof HubError)) console.error('[hub_error]', error);
  return error instanceof HubError ? json({ error: error.message }, error.status) : json({ error: 'Chưa xử lý được yêu cầu. Vui lòng tải lại hoặc kiểm tra cấu hình máy chủ.' }, 500);
}
export function callbackError(r: Request, error: unknown) {
  const url = new URL('/', origin(r));
  url.searchParams.set('facebook', 'error');
  url.searchParams.set('reason', error instanceof HubError ? error.message : 'Chưa hoàn tất được kết nối Facebook. Vui lòng thử lại.');
  return new Response(null, { status: 303, headers: { location: url.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
