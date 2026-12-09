export class HubError extends Error {
  constructor(message, status = 400, kind = 'validation', providerCode = null) {
    super(message); this.status = status; this.kind = kind; this.providerCode = providerCode;
  }
}
export function validateVersion(version) {
  if (!/^v[0-9]{1,3}\.[0-9]{1,2}$/.test(version)) throw new HubError('Phiên bản Graph API cần có dạng v25.0.');
  return version;
}
export async function metaRequest(version, path, token, fetcher = fetch) {
  validateVersion(version);
  let response;
  try {
    response = await fetcher(`https://graph.facebook.com/${version}/${path}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
    });
  } catch { throw new HubError('Không liên lạc được với Facebook. Vui lòng thử lại.', 502, 'network'); }
  let data;
  try { data = await response.json(); } catch { throw new HubError('Facebook trả về dữ liệu chưa hợp lệ.', 502, 'provider'); }
  if (!response.ok || data.error) {
    const code = data.error?.code;
    if (code === 190) throw new HubError('Kết nối Facebook không còn hiệu lực. Vui lòng đăng nhập Facebook lại.', 401, 'token');
    if (code === 10 || code === 200) throw new HubError('Ứng dụng chưa được cấp đủ quyền. Kiểm tra cấu hình Meta và quyền Page.', 403, 'permission');
    throw new HubError(`Facebook từ chối yêu cầu${Number.isInteger(code) ? ` (mã ${code})` : ''}. Vui lòng kiểm tra ứng dụng Meta.`, 502, 'provider', code);
  }
  return data;
}
export async function listManagedPages(version, token, fetcher = fetch) {
  const pages = new Map(); let after = '';
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams({ fields: 'id,name,tasks,access_token', limit: '100' });
    if (after) params.set('after', after);
    const result = await metaRequest(version, `me/accounts?${params}`, token, fetcher);
    if (!Array.isArray(result.data)) throw new HubError('Facebook chưa trả về danh sách Page hợp lệ.', 502, 'provider');
    for (const item of result.data) {
      if (typeof item.id !== 'string' || !/^\d+$/.test(item.id) || typeof item.name !== 'string') continue;
      pages.set(item.id, { id: item.id, name: item.name, tasks: Array.isArray(item.tasks) ? item.tasks.filter(x => typeof x === 'string') : [], token: typeof item.access_token === 'string' ? item.access_token : null });
    }
    if (!result.paging?.next) return [...pages.values()];
    const next = result.paging?.cursors?.after;
    if (!next || next === after) throw new HubError('Facebook chưa trả đầy đủ các trang dữ liệu. Vui lòng thử lại.', 502, 'pagination');
    after = next;
  }
  throw new HubError('Danh sách Page quá lớn cho một lần đồng bộ. Chưa cập nhật dữ liệu; cần điều chỉnh cách đồng bộ.', 422, 'pagination');
}
export async function exchangeCode(config, code, redirectUri, fetcher = fetch) {
  const endpoint = `https://graph.facebook.com/${validateVersion(config.graphVersion)}/oauth/access_token`;
  const first = new URL(endpoint);
  first.search = new URLSearchParams({ client_id: config.appId, client_secret: config.appSecret, redirect_uri: redirectUri, code }).toString();
  let result;
  try { const r = await fetcher(first, { signal: AbortSignal.timeout(20000) }); result = await r.json(); if (!r.ok || !result.access_token) throw new Error(); }
  catch { throw new HubError('Chưa đổi được mã đăng nhập Facebook. Kiểm tra App ID, App Secret và địa chỉ chuyển hướng khớp hoàn toàn.', 502, 'exchange'); }
  let token = result.access_token; let expiresIn = result.expires_in;
  const longer = new URL(endpoint);
  longer.search = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: config.appId, client_secret: config.appSecret, fb_exchange_token: token }).toString();
  try { const r = await fetcher(longer, { signal: AbortSignal.timeout(20000) }); const data = await r.json(); if (r.ok && data.access_token) { token = data.access_token; expiresIn = data.expires_in; } } catch { /* A valid short-lived grant can still list Pages. */ }
  return { token, expires: Number.isFinite(expiresIn) ? Date.now() + expiresIn * 1000 : null };
}
