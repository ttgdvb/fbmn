import assert from 'node:assert/strict';
const base=process.env.HUB_LOCAL_TEST_URL||'http://127.0.0.1:5179';
if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw new Error('Disposable loopback accounts only.');
const suffix=Date.now().toString(36),temp='Local-temporary-2026!',password='Local-personal-2026!',pageId='8880000001',groups=[];
function client(){let cookie='';return async(body,path='/api/hub',origin=base)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(body?{origin,'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const c=r.headers.getSetCookie().find(v=>v.startsWith('vb_session='));if(c)cookie=c.split(';')[0];const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={};}return{status:r.status,data,text};};}
async function expect(c,body,status=200,path,origin){const r=await c(body,path,origin);assert.equal(r.status,status,r.text);return r.data;}
const admin=client(),staff=client(),stale=client(),anon=client();
await expect(admin,{action:'login',username:'local.test.owner',password:'Only-local-test-2026!'});
const initial=await expect(admin),username=`local.lifecycle.${suffix}`;
const created=await expect(admin,{action:'createUser',name:'[LOCAL TEST] Lifecycle',username,password:temp,grants:[{pageId,role:'viewer',canPublish:true,canMessage:true}]});
await expect(staff,{action:'login',username,password:temp});
await expect(staff,{action:'deleteUser',userId:created.userId},428);
await expect(staff,{action:'changePassword',currentPassword:temp,newPassword:password});
await expect(stale,{action:'login',username,password});
const edit=(patch={})=>({action:'updateUser',userId:created.userId,name:'[LOCAL TEST] Tên đã sửa',username,originalName:'[LOCAL TEST] Lifecycle',originalUsername:username,...patch});
for(const body of [edit(),{action:'deleteUser',userId:created.userId},{action:'restoreUser',userId:created.userId}]){
 await expect(anon,body,401);await expect(staff,body,403);await expect(admin,body,403,'/api/hub','https://untrusted.invalid');
 await expect(admin,{...body,userId:initial.user.id},403);
}
groups.push('Only admin manages lifecycle; anonymous, temporary-password, employee, CSRF and owner-target requests are denied');
await expect(admin,edit({username:initial.user.username}),409);await expect(admin,edit({name:''}),400);await expect(admin,edit({originalName:'stale snapshot'}),409);
await expect(admin,edit());assert.equal((await expect(staff)).user.name,'[LOCAL TEST] Tên đã sửa');assert.equal((await expect(stale)).user.id,created.userId);
const renamed=`local.renamed.${suffix}`;
await expect(admin,edit({name:'[LOCAL TEST] Tên đã sửa',username:renamed,originalName:'[LOCAL TEST] Tên đã sửa',owner:1,active:false}));
assert.equal((await expect(staff)).user,null);assert.equal((await expect(stale)).user,null);
await expect(staff,{action:'login',username,password},401);await expect(staff,{action:'login',username:renamed,password});
let state=await expect(staff);assert.equal(state.user.owner,0);assert.equal(state.pages[0].id,pageId);assert.equal(state.pages[0].can_publish,1);
groups.push('Name edits preserve sessions; login rename invalidates every session, keeps the password and Page rights, and ignores privilege flags');
await expect(admin,{action:'deleteUser',userId:created.userId});await expect(admin,{action:'deleteUser',userId:created.userId});
assert.equal((await expect(staff)).user,null);await expect(staff,{action:'login',username:renamed,password},401);
await expect(staff,null,401,'/api/bulk-posts');await expect(staff,null,401,`/api/page-tools?pageId=${pageId}&view=conversations`);
state=await expect(admin);let user=state.users.find(u=>u.id===created.userId);assert.ok(user.deleted_at);assert.equal(user.active,0);assert.ok(!state.grants.some(g=>g.user_id===created.userId));assert.ok(state.audit.some(a=>a.action==='Xóa mềm tài khoản'&&a.subject===renamed));
await expect(admin,{action:'createUser',name:'Reused deleted login',username:renamed,password:temp},409);
for(const body of [edit({originalName:user.name,originalUsername:renamed}),{action:'setUserActive',userId:user.id,active:true},{action:'resetUserPassword',userId:user.id,password:temp},{action:'savePermissions',userId:user.id,grants:[{pageId,role:'manager'}]}])await expect(admin,body,409);
groups.push('Deletion revokes all active access, removes Page grants, reserves the login, retains the record/audit and blocks normal account mutations');
await expect(admin,{action:'restoreUser',userId:user.id});state=await expect(admin);user=state.users.find(u=>u.id===created.userId);assert.equal(user.deleted_at,null);assert.equal(user.active,0);assert.equal(user.must_change_password,1);assert.ok(!state.grants.some(g=>g.user_id===user.id));
await expect(staff,{action:'login',username:renamed,password},401);
await expect(admin,{action:'setUserActive',userId:user.id,active:true});await expect(staff,{action:'login',username:renamed,password});assert.equal((await expect(staff)).user.must_change_password,1);await expect(staff,null,428,'/api/bulk-posts');
await expect(staff,{action:'changePassword',currentPassword:password,newPassword:'Local-restored-2026!'});assert.deepEqual((await expect(staff)).pages,[]);
groups.push('Restoration keeps the account locked with no Page access, never revives old sessions and requires a password change after explicit unlocking');
const final=await expect(admin);assert.equal(final.user.id,initial.user.id);assert.equal(final.pages.length,initial.pages.length);assert.equal(final.connections.length,initial.connections.length);
for(const value of ['password_hash','user_token','app_secret',temp,password])assert.ok(!JSON.stringify(final).includes(value));
groups.push('Owner, Facebook connections and Page catalog remain unchanged; responses do not disclose credentials');
console.log(JSON.stringify({passed:groups.length,groups,uiAccountId:created.userId,uiUsername:renamed,fixture:'local only; no Facebook calls'},null,2));
