import assert from 'node:assert/strict';
const base=process.env.HUB_LOCAL_TEST_URL||'http://127.0.0.1:5179';if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw new Error('Loopback fixtures only.');
const A='8880000001',B='8880000002',C='8880000003',suffix=Date.now().toString(36),temp='Local-temporary-2026!',password='Local-personal-2026!',groups=[];
function client(){let cookie='';return async(path,body,origin=base)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(body?{origin,'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const session=r.headers.getSetCookie().find(c=>c.startsWith('vb_session='));if(session)cookie=session.split(';')[0];const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={};}return{status:r.status,data,text};};}
async function expect(c,path,body,status=200,origin=base){const r=await c(path,body,origin);assert.equal(r.status,status,r.text);return r.data;}
const admin=client(),anon=client(),publisher=client(),messenger=client(),both=client();
await expect(admin,'/api/hub',{action:'login',username:'local.test.owner',password:'Only-local-test-2026!'});
for(const [label,c,grants]of [['publisher',publisher,[{pageId:A,role:'viewer',canPublish:true}]],['messenger',messenger,[{pageId:B,role:'viewer',canMessage:true}]],['both',both,[{pageId:A,role:'viewer',canPublish:true,canMessage:true},{pageId:B,role:'viewer',canPublish:true,canMessage:true}]]]){
 const username=`local.post-unread.${label}.${suffix}`,created=await expect(admin,'/api/hub',{action:'createUser',name:`[LOCAL TEST] ${label}`,username,password:temp,grants});c.userId=created.userId;await expect(c,'/api/hub',{action:'login',username,password:temp});await expect(c,'/api/inbox-unread',undefined,428);await expect(c,'/api/page-tools',{action:'delete-post',pageId:A},428);await expect(c,'/api/hub',{action:'changePassword',currentPassword:temp,newPassword:password});
}
await expect(anon,'/api/inbox-unread',undefined,401);await expect(anon,'/api/page-tools',{action:'delete-post',pageId:A},401);
groups.push('Authentication and mandatory password change protect both unread counters and post mutations');
const pub=await expect(publisher,'/api/inbox-unread'),msg=await expect(messenger,'/api/inbox-unread'),full=await expect(both,'/api/inbox-unread');assert.deepEqual(pub.pages,[]);assert.deepEqual(msg.pages.map(p=>p.pageId),[B]);assert.deepEqual(full.pages.map(p=>p.pageId),[A,B]);assert.ok(full.pages.every(p=>p.count===null));assert.equal(full.complete,false);assert.ok(!JSON.stringify(full).includes(C));
await expect(both,'/api/inbox-unread?after=bad',undefined,400);
groups.push('Unread counts include only Messenger-authorized Pages; disconnected sources are unknown rather than a fabricated zero');
for(const action of ['edit-post','delete-post']){const body={action,pageId:A,postId:A+'_999',originalText:'local',text:'new',requestId:crypto.randomUUID()};await expect(publisher,'/api/page-tools',body,409);await expect(both,'/api/page-tools',body,409);await expect(admin,'/api/page-tools',body,409);await expect(messenger,'/api/page-tools',body,403);await expect(both,'/api/page-tools',{...body,pageId:C},403);await expect(both,'/api/page-tools',body,403,'https://untrusted.invalid');}
groups.push('Admin and permitted staff share edit/delete routes, with CSRF and cross-Page denial before any Meta write');
await expect(admin,'/api/hub',{action:'savePermissions',userId:both.userId,grants:[{pageId:B,role:'viewer',canMessage:true}]});assert.deepEqual((await expect(both,'/api/inbox-unread')).pages.map(p=>p.pageId),[B]);await expect(both,'/api/page-tools',{action:'edit-post',pageId:A},403);
await expect(admin,'/api/hub',{action:'setUserActive',userId:both.userId,active:false});await expect(both,'/api/inbox-unread',undefined,401);
groups.push('Revoking Page capabilities and locking the account immediately remove counters and block mutation requests');
console.log(JSON.stringify({passed:groups.length,groups,fixture:'localhost; no real Meta calls'},null,2));
