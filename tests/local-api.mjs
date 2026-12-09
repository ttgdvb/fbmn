import assert from 'node:assert/strict';
const base = process.env.HUB_LOCAL_TEST_URL || 'http://127.0.0.1:5179';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('These disposable-account tests are restricted to loopback development.');
let cookies = new Map();
const fixture = { name: 'Quản trị kiểm thử', username: 'local.test.owner', password: 'Only-local-test-2026!' };
const report = [];
async function request(path, body, options = {}) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { ...(body ? { 'content-type': 'application/json', origin: base } : {}), ...(cookies.size ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...options.headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  for (const value of response.headers.getSetCookie()) { const [pair] = value.split(';'); const equal = pair.indexOf('='); const key = pair.slice(0, equal), content = pair.slice(equal + 1); content ? cookies.set(key, content) : cookies.delete(key); }
  return response;
}
let r = await request('/api/hub');
const initial = await r.json();
assert.equal(initial.user, null); report.push('Anonymous state does not expose settings or Page data');
r = await request('/api/facebook/connect'); assert.equal(r.status, 401); report.push('Anonymous Facebook connection denied');
if (!initial.initialized) {
  r = await request('/api/hub', { action: 'setup', ...fixture }); assert.equal(r.status, 403); report.push('Bootstrap denied without platform owner identity');
  r = await request('/signin-with-chatgpt?return_to=/'); assert.ok([302, 303].includes(r.status));
  r = await request('/api/hub', { action: 'setup', ...fixture }); assert.equal(r.status, 200, await r.text());
  report.push('Development-only platform identity bootstraps one internal owner');
} else {
  r = await request('/api/hub', { action: 'login', username: fixture.username, password: fixture.password }); assert.equal(r.status, 200); report.push('Existing local owner can sign in');
}
r = await request('/signin-with-chatgpt?return_to=/'); assert.ok([302, 303].includes(r.status));
r = await request('/api/hub', { action: 'setup', ...fixture }); assert.equal(r.status, 409); report.push('Duplicate owner bootstrap denied');
r = await request('/api/hub', { action: 'saveSelection', ids: [] }, { headers: { origin: 'https://untrusted.invalid' } }); assert.equal(r.status, 403); report.push('Cross-origin mutation denied');
r = await request('/api/hub', { action: 'saveConfig', appId: '123456789', appSecret: 'fixture-secret-not-real', graphVersion: 'v25.0' }); assert.equal(r.status, 404); report.push('End-user configuration endpoint removed');
r = await request('/api/hub'); const safeState = await r.text();
for (const forbidden of ['fixture-secret', 'password_hash', 'user_token', 'app_secret', 'app_id', 'callbackUrl', 'encryptionReady']) assert.equal(safeState.includes(forbidden), false, forbidden);
const configured = JSON.parse(safeState).configured;
assert.equal(configured, process.env.HUB_EXPECT_PROVIDER_READY === '1'); report.push('State exposes only provider activation status, never configuration or tokens');
r = await request('/api/facebook/callback?state=forged'); assert.equal(r.status, 303); assert.equal(new URL(r.headers.get('location')).searchParams.get('facebook'), 'error'); report.push('Invalid OAuth state rejected');
r = await request('/api/facebook/connect');
if (configured) {
  assert.equal(r.status, 302);
  const oauthUrl = new URL(r.headers.get('location')); assert.equal(oauthUrl.host, 'www.facebook.com'); assert.equal(oauthUrl.searchParams.get('redirect_uri'), base + '/api/facebook/callback'); assert.equal(oauthUrl.searchParams.get('scope'), 'pages_show_list,business_management'); assert.equal(oauthUrl.href.includes('fixture-secret'), false); report.push('Provider-prepared OAuth redirects to Meta without asking the user for any application codes');
  const state = oauthUrl.searchParams.get('state');
  r = await request('/api/facebook/callback?error=access_denied&state=' + encodeURIComponent(state)); assert.equal(r.status, 303); assert.equal(new URL(r.headers.get('location')).searchParams.get('facebook'), 'cancelled');
  r = await request('/api/facebook/callback?error=access_denied&state=' + encodeURIComponent(state)); assert.equal(new URL(r.headers.get('location')).searchParams.get('facebook'), 'error'); report.push('Denied consent is handled and OAuth state cannot be replayed');
} else {
  assert.equal(r.status, 503); const message = await r.text(); assert.ok(message.includes('chưa được kích hoạt')); assert.equal(message.includes('App Secret'), false); report.push('Unactivated provider returns an honest unavailable status without an end-user setup form');
}
r = await request('/api/hub', { action: 'saveSelection', ids: ['99999999'] }); assert.equal(r.status, 409); report.push('Unreturned Page IDs cannot be selected');
r = await request('/api/hub', { action: 'logout' }); assert.equal(r.status, 200);
r = await request('/api/facebook/connect'); assert.equal(r.status, 401); report.push('Logged-out sessions cannot initiate Facebook connection');
r = await request('/api/hub', { action: 'login', username: fixture.username, password: 'wrong-password' }); assert.equal(r.status, 401);
r = await request('/api/hub', { action: 'login', username: fixture.username, password: fixture.password }); assert.equal(r.status, 200); report.push('Internal password login works and rejects a wrong password');
console.log(report.map((line, i) => `${i + 1}. PASS ${line}`).join('\n'));
console.log('No request was sent to Facebook. Only local test data was created.');
