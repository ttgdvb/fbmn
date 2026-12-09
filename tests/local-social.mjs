import assert from 'node:assert/strict';
const base = process.env.HUB_LOCAL_TEST_URL || 'http://127.0.0.1:5179';
if (!['127.0.0.1','localhost'].includes(new URL(base).hostname)) throw new Error('Only disposable loopback fixtures are permitted.');
const A='8880000001', B='8880000002', temp='Local-temporary-2026!', password='Local-personal-2026!', groups=[];
function client() {
  let cookie='';
  return async (path='/api/hub', body, origin=base) => {
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(body?{'content-type':'application/json',origin}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const session=r.headers.getSetCookie().find(c=>c.startsWith('vb_session=')); if(session)cookie=session.split(';')[0];
    const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={error:text};} return {status:r.status,data,text};
  };
}
async function expect(c,path,body,status=200,origin=base) {const r=await c(path,body,origin);assert.equal(r.status,status,r.text);return r.data;}
const admin=client(),anon=client(),reader=client(),publisher=client(),messenger=client(), suffix=Date.now().toString(36);
await expect(admin,'/api/hub',{action:'login',username:'local.test.owner',password:'Only-local-test-2026!'});
const initial=await expect(admin,'/api/hub'); assert.ok(initial.pages.some(p=>p.id===A));
for(const [name,grants,c] of [
  ['reader',[{pageId:A,role:'manager'}],reader],
  ['publisher',[{pageId:A,role:'viewer',canPublish:true,canMessage:false}],publisher],
  ['messenger',[{pageId:B,role:'viewer',canPublish:false,canMessage:true}],messenger],
]) {
  const username=`local.social.${name}.${suffix}`;
  const created=await expect(admin,'/api/hub',{action:'createUser',name:`[LOCAL TEST] ${name}`,username,password:temp,grants});
  c.userId=created.userId;
  await expect(c,'/api/hub',{action:'login',username,password:temp});
  await expect(c,`/api/page-tools?pageId=${name==='messenger'?B:A}&view=posts`,undefined,428);
  await expect(c,'/api/page-tools',{action:'publish',pageId:A,text:'must not publish',requestId:crypto.randomUUID()},428);
  await expect(c,'/api/hub',{action:'changePassword',currentPassword:temp,newPassword:password});
}
groups.push('The mandatory password change also protects every new Page API endpoint');
const readerState=await expect(reader,'/api/hub'); assert.equal(readerState.pages[0].can_publish,0);assert.equal(readerState.pages[0].can_message,0);
for(const view of ['posts','conversations','messages']) await expect(reader,`/api/page-tools?pageId=${A}&view=${view}`,undefined,403);
for(const action of ['publish','message']) await expect(reader,'/api/page-tools',{action,pageId:A,text:'denied',requestId:crypto.randomUUID(),canPublish:true,canMessage:true},403);
groups.push('Existing Page viewers and managers receive no publishing or private inbox access by default');
const pubState=await expect(publisher,'/api/hub'), msgState=await expect(messenger,'/api/hub');
assert.equal(pubState.pages[0].can_publish,1);assert.equal(pubState.pages[0].can_message,0);assert.equal(msgState.pages[0].can_publish,0);assert.equal(msgState.pages[0].can_message,1);
for(const [c,own,other,view,wrongView] of [[publisher,A,B,'posts','conversations'],[messenger,B,A,'conversations','posts']]) {
  await expect(c,`/api/page-tools?pageId=${own}&view=${view}`,undefined,409);
  await expect(c,`/api/page-tools?pageId=${other}&view=${view}`,undefined,403);
  await expect(c,`/api/page-tools?pageId=${own}&view=${wrongView}`,undefined,403);
}
groups.push('Publishing and Messenger permissions are independent and cannot cross Page boundaries');
await expect(publisher,'/api/page-tools',{action:'publish',pageId:A,text:'no live Meta request',requestId:crypto.randomUUID()},409);
await expect(messenger,'/api/page-tools',{action:'message',pageId:B,text:'no live Meta request',conversationId:'t_fake',requestId:crypto.randomUUID()},409);
groups.push('Missing Meta configuration fails before any attempted external post or message');
await expect(publisher,'/api/page-tools',{action:'publish',pageId:A,text:'cross origin',requestId:crypto.randomUUID()},403,'https://untrusted.invalid');
await expect(anon,`/api/page-tools?pageId=${A}&view=posts`,undefined,401);
await expect(anon,'/api/page-tools',{action:'publish',pageId:A,text:'anonymous'},401);
groups.push('Unauthenticated and cross-origin requests cannot invoke the new write endpoints');
const grantsBefore=(await expect(admin,'/api/hub')).grants;
await expect(admin,'/api/hub',{action:'savePermissions',userId:reader.userId,grants:[{pageId:A,role:'viewer',canPublish:'true'}]},400);
await expect(admin,'/api/hub',{action:'savePermissions',userId:reader.userId,grants:[{pageId:A,role:'viewer',canMessage:1}]},400);
assert.deepEqual((await expect(admin,'/api/hub')).grants,grantsBefore);
groups.push('Malformed capability grants are rejected without changing existing permissions');
await expect(admin,'/api/hub',{action:'savePermissions',userId:publisher.userId,grants:[{pageId:A,role:'viewer'}]});
await expect(publisher,`/api/page-tools?pageId=${A}&view=posts`,undefined,403);
await expect(admin,'/api/hub',{action:'savePermissions',userId:messenger.userId,grants:[]});
await expect(messenger,`/api/page-tools?pageId=${B}&view=conversations`,undefined,403);
assert.deepEqual((await expect(messenger,'/api/hub')).pages,[]);
groups.push('Revoking a capability or Page applies to an already signed-in employee immediately');
for(const state of [readerState,pubState,msgState]) {for(const p of state.pages)for(const key of ['token','scopes','tasks','connection_id','connection_status'])assert.equal(p[key],undefined);assert.equal(state.users,undefined);assert.deepEqual(state.connections,[]);}
groups.push('New capability diagnostics never expose Page tokens, user directories or source connections');
console.log(JSON.stringify({passed:groups.length,groups,fixture:'local only',uiUsername:`local.social.publisher.${suffix}`},null,2));
