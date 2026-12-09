import assert from 'node:assert/strict';
const base = process.env.HUB_LOCAL_TEST_URL || 'http://127.0.0.1:5179';
if (!['127.0.0.1','localhost'].includes(new URL(base).hostname)) throw new Error('RBAC tests are restricted to disposable loopback development data.');
const P1 = '8880000001', P2 = '8880000002', P3 = '8880000003';
const temp = 'Local-temporary-2026!', password = 'Local-personal-2026!', reset = 'Local-reset-only-2026!';
const report = [];
function client() {
  const cookies = new Map();
  return async (body, path = '/api/hub', extraHeaders = {}) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { ...(body ? { 'content-type': 'application/json', origin: base } : {}), cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; '), ...extraHeaders }, ...(body ? { body: JSON.stringify(body) } : {}) });
    for (const value of r.headers.getSetCookie()) { const [pair] = value.split(';'); const n = pair.indexOf('='); const k = pair.slice(0,n), v = pair.slice(n+1); v ? cookies.set(k,v) : cookies.delete(k); }
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = {}; }
    return { status: r.status, data, text, headers: r.headers };
  };
}
async function expect(c, body, status = 200, path) { const r = await c(body,path); assert.equal(r.status,status,r.text); return r; }
const admin = client(), alice = client(), bob = client(), stale = client(), anon = client();
await expect(admin,{ action: 'login', username: 'local.test.owner', password: 'Only-local-test-2026!' });
const initial = (await admin()).data; assert.equal(initial.user.owner,1);
for (const id of [P1,P2,P3]) assert.ok(initial.pages.some(p => p.id === id),'Apply the local RBAC fixture first');
const suffix = Date.now().toString(36), aliceName = `local.alice.${suffix}`, bobName = `local.bob.${suffix}`;
const createdA = await expect(admin,{ action:'createUser', name:'Nhân viên kiểm thử A', username:aliceName.toUpperCase(), password:temp, owner:1, grants:[{ pageId:P1, role:'viewer' }] });
const a = createdA.data.userId;
assert.equal(createdA.data.username,aliceName); assert.equal(createdA.data.assignedPageCount,1); assert.equal(createdA.text.includes(temp),false);
const createdB = await expect(admin,{ action:'createUser', name:'Nhân viên kiểm thử B', username:bobName, password:temp, grants:[{ pageId:P2, role:'manager' }] });
const b = createdB.data.userId;
const provisioned = (await admin()).data;
assert.ok(provisioned.grants.some(g => g.user_id === a && g.page_id === P1 && g.role === 'viewer'));
assert.ok(provisioned.grants.some(g => g.user_id === b && g.page_id === P2 && g.role === 'manager'));
report.push('Creating an employee saves initial Page grants together and returns normalized login details without a password');
for (const [i, grants, status] of [[1,[{ pageId:'999999999999',role:'viewer' }],409],[2,[{ pageId:P1,role:'owner' }],400],[3,[{ pageId:P1,role:'viewer' },{ pageId:P1,role:'manager' }],400],[4,'invalid',400]]) {
  const rejected = `local.rejected.${suffix}.${i}`;
  await expect(admin,{ action:'createUser',name:'Rejected creation',username:rejected,password:temp,grants },status);
  assert.equal((await admin()).data.users.some(u => u.username === rejected),false);
}
report.push('Invalid initial grants never leave behind a partially created employee account');
await expect(admin,{ action:'createUser', name:'Duplicate', username:aliceName, password:temp },409);
await expect(anon,{ action:'createUser', name:'Untrusted', username:'untrusted.user', password:temp },401);
report.push('Only the existing admin creates accounts; supplied owner flags cannot create another admin');
await expect(alice,{ action:'login', username:aliceName, password:temp });
await expect(stale,{ action:'login', username:aliceName, password:temp });
let state = (await alice()).data;
assert.equal(state.user.owner,0); assert.equal(state.user.must_change_password,1); assert.deepEqual(state.pages,[]);
await expect(alice,{ action:'setBranch', id:P1, branch:'tampered' },428);
await expect(alice,null,428,'/api/facebook/connect');
report.push('A temporary password cannot access Page data or business actions before being changed');
await expect(alice,{ action:'changePassword', currentPassword:'wrong', newPassword:password },403);
const changed = await expect(alice,{ action:'changePassword', currentPassword:temp, newPassword:password });
assert.ok(changed.headers.get('set-cookie').includes('HttpOnly'));
assert.ok(changed.headers.get('set-cookie').includes('SameSite=Lax'));
assert.equal((await stale()).data.user,null);
report.push('Changing the password rotates the session and invalidates all previous sessions');
await expect(bob,{ action:'login', username:bobName, password:temp });
await expect(bob,{ action:'changePassword', currentPassword:temp, newPassword:password });
state = (await alice()).data;
assert.deepEqual(state.pages.map(p => p.id),[P1]); assert.equal(state.pages[0].page_role,'viewer');
for (const key of ['users','grants','audit','configured']) assert.equal(state[key],undefined);
assert.deepEqual(state.connections,[]);
for (const p of state.pages) for (const key of ['token','tasks','connection_id']) assert.equal(p[key],undefined);
assert.deepEqual((await bob()).data.pages.map(p => p.id),[P2]);
report.push('Each employee receives only assigned Page metadata, never the user directory, connection details or credentials');
await expect(alice,{ action:'setBranch', id:P1, branch:'Denied viewer change' },403);
await expect(bob,{ action:'setBranch', id:P1, branch:'Denied other Page' },403);
await expect(bob,{ action:'setBranch', id:P3, branch:'Denied unassigned Page' },403);
await expect(bob,{ action:'setBranch', id:P2, branch:'Local manager update' });
assert.equal((await bob()).data.pages[0].branch,'Local manager update');
report.push('Managers can update assigned Page information; viewers and cross-Page writes are denied on the server');
for (const body of [
  { action:'createUser', name:'Escalation', username:'escalated.user', password:temp, owner:1 },
  { action:'savePermissions', userId:a, grants:[{ pageId:P3, role:'manager' }] },
  { action:'setUserActive', userId:b, active:false },
  { action:'resetUserPassword', userId:b, password:reset },
  { action:'refresh' }, { action:'disconnect', id:'local-rbac-fixture' }, { action:'saveSelection', ids:[P1] },
]) await expect(alice,body,403);
await expect(alice,null,403,'/api/facebook/connect');
report.push('Employee requests cannot manage accounts, change grants, refresh, connect or disconnect Facebook');
await expect(admin,{ action:'savePermissions', userId:a, grants:[{ pageId:'999999999999', role:'manager' }] },409);
await expect(admin,{ action:'savePermissions', userId:a, grants:[{ pageId:P1, role:'owner' }] },400);
await expect(admin,{ action:'savePermissions', userId:a, grants:[{ pageId:P1, role:'viewer' },{ pageId:P1, role:'manager' }] },400);
assert.equal((await alice()).data.pages[0].page_role,'viewer');
report.push('Invalid, duplicate or foreign Page grants are rejected atomically without losing existing rights');
await expect(admin,{ action:'savePermissions', userId:a, grants:[{ pageId:P2, role:'manager' }] });
assert.deepEqual((await alice()).data.pages.map(p => p.id),[P2]);
await expect(alice,{ action:'setBranch', id:P1, branch:'Revoked' },403);
await expect(alice,{ action:'setBranch', id:P2, branch:'New assignment works' });
await expect(admin,{ action:'savePermissions', userId:a, grants:[{ pageId:P2, role:'viewer' }] });
await expect(alice,{ action:'setBranch', id:P2, branch:'Downgraded' },403);
report.push('Reassignment, revocation and role downgrades apply to existing sessions on the next request');
await expect(admin,{ action:'setUserActive', userId:a, active:false });
assert.equal((await alice()).data.user,null);
await expect(alice,{ action:'login', username:aliceName, password },401);
await expect(admin,{ action:'setUserActive', userId:a, active:true });
assert.equal((await alice()).data.user,null);
await expect(alice,{ action:'login', username:aliceName, password });
report.push('Locking an account invalidates every session; reopening requires a new login');
await expect(admin,{ action:'resetUserPassword', userId:b, password:reset });
assert.equal((await bob()).data.user,null);
await expect(bob,{ action:'login', username:bobName, password },401);
await expect(bob,{ action:'login', username:bobName, password:reset });
assert.equal((await bob()).data.user.must_change_password,1);
await expect(bob,{ action:'setBranch', id:P2, branch:'Blocked until new password' },428);
await expect(bob,{ action:'changePassword', currentPassword:reset, newPassword:password });
report.push('Admin password reset revokes sessions, rejects the old password and enforces another personal password change');
for (const body of [
  { action:'setUserActive', userId:initial.user.id, active:false },
  { action:'resetUserPassword', userId:initial.user.id, password:reset },
  { action:'savePermissions', userId:initial.user.id, grants:[] },
]) await expect(admin,body,403);
assert.equal((await admin()).data.user.owner,1);
report.push('The original admin cannot be locked, reset or downgraded through employee administration');
await expect(admin,{ action:'savePermissions', userId:a, grants:[] });
assert.deepEqual((await alice()).data.pages,[]);
await expect(alice,{ action:'setBranch', id:P2, branch:'No grant' },403);
const crossOrigin = await admin({ action:'setUserActive', userId:a, active:false },'/api/hub',{ origin:'https://untrusted.invalid' }); assert.equal(crossOrigin.status,403);
report.push('Removing every Page grants zero access, and cross-origin account mutations remain blocked');
await expect(admin,{ action:'savePermissions', userId:a, grants:[{ pageId:P1, role:'viewer' },{ pageId:P2, role:'manager' }] });
const final = await admin();
for (const secret of [temp,password,reset,'password_hash','user_token','app_secret','"salt"']) assert.equal(final.text.includes(secret),false,secret);
assert.ok(final.data.audit.some(x => x.action === 'Cập nhật quyền Page'));
assert.ok(final.data.audit.some(x => x.action === 'Đặt lại mật khẩu'));
report.push('Admin activity is recorded without passwords or Facebook credentials in API output');
const unknown = `unknown.${suffix}`;
for (let i=0;i<5;i++) await expect(anon,{ action:'login', username:unknown, password:'wrong' },401);
await expect(anon,{ action:'login', username:unknown, password:'wrong' },429);
report.push('Repeated password guesses trigger account/IP throttling');
console.log(report.map((x,i) => `${i+1}. PASS ${x}`).join('\n'));
console.log(JSON.stringify({ localQaUser:aliceName, localQaUserId:a, fixturePassword:'Defined in this disposable local test only', assignedPages:2 }));
console.log('No Facebook requests or hosted database writes were performed.');
