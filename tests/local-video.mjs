import assert from 'node:assert/strict';
const base=process.env.HUB_LOCAL_TEST_URL||'http://127.0.0.1:5179';if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw new Error('Local disposable fixtures only.');
const pageId='8880000001',other='8880000002',groups=[];
function client(){let cookie='';return async(path,body,origin=base)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(body?{origin,'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const session=r.headers.getSetCookie().find(c=>c.startsWith('vb_session='));if(session)cookie=session.split(';')[0];const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={};}return{status:r.status,data,text};};}
async function expect(c,path,body,status=200,origin=base){const r=await c(path,body,origin);assert.equal(r.status,status,r.text);return r.data;}
const admin=client(),staff=client(),anon=client(),username=`local.video.${Date.now().toString(36)}`;
await expect(admin,'/api/hub',{action:'login',username:'local.test.owner',password:'Only-local-test-2026!'});
const created=await expect(admin,'/api/hub',{action:'createUser',name:'[LOCAL TEST] Video publisher',username,password:'Local-temporary-2026!',grants:[{pageId,role:'viewer',canPublish:true}]});
await expect(staff,'/api/hub',{action:'login',username,password:'Local-temporary-2026!'});
await expect(staff,`/api/page-videos?pageId=${pageId}`,undefined,428);
await expect(staff,'/api/page-videos',{action:'start',pageId},428);
await expect(staff,'/api/hub',{action:'changePassword',currentPassword:'Local-temporary-2026!',newPassword:'Local-personal-2026!'});
await expect(anon,`/api/page-videos?pageId=${pageId}`,undefined,401);await expect(anon,'/api/page-videos',{action:'start',pageId},401);
groups.push('Video routes enforce authentication and mandatory password change');
const history=await expect(staff,`/api/page-videos?pageId=${pageId}`);assert.deepEqual(history.uploads,[]);
await expect(staff,`/api/page-videos?pageId=${other}`,undefined,403);
await expect(staff,'/api/page-videos',{action:'start',pageId},403,'https://untrusted.invalid');
groups.push('Only publishers on the selected Page can access history; CSRF and cross-Page access are blocked');
await expect(staff,'/api/page-videos',{action:'start',pageId,requestId:crypto.randomUUID()},409);
await expect(staff,'/api/page-videos',{action:'finish',pageId,id:crypto.randomUUID()},409);
groups.push('Unconfigured Meta connections are blocked before any upload or publication request');
await expect(admin,'/api/hub',{action:'savePermissions',userId:created.userId,grants:[{pageId,role:'manager'}]});
await expect(staff,`/api/page-videos?pageId=${pageId}`,undefined,403);await expect(staff,'/api/page-videos',{action:'start',pageId},403);
await expect(admin,'/api/hub',{action:'savePermissions',userId:created.userId,grants:[{pageId,role:'viewer',canPublish:true}]});
groups.push('Revoking publish rights blocks an existing session; manager role does not implicitly authorize video');
console.log(JSON.stringify({passed:groups.length,groups,uiUsername:username,fixture:'local only'},null,2));
