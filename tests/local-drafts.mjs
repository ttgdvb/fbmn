import assert from 'node:assert/strict';
const base=process.env.HUB_LOCAL_TEST_URL||'http://127.0.0.1:5179';
if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw new Error('Local disposable fixtures only.');
const pageId='8880000001',other='8880000002',groups=[];
function client(){let cookie='';return async(path,body,origin=base)=>{const form=body instanceof FormData;const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(body?{origin,...(form?{}:{'content-type':'application/json'})}:{})},...(body?{body:form?body:JSON.stringify(body)}:{})});const session=r.headers.getSetCookie().find(c=>c.startsWith('vb_session='));if(session)cookie=session.split(';')[0];const bytes=new Uint8Array(await r.arrayBuffer()),text=new TextDecoder().decode(bytes);let data;try{data=JSON.parse(text);}catch{data={};}return{status:r.status,data,bytes,text};};}
async function expect(c,path,body,status=200,origin=base){const r=await c(path,body,origin);assert.equal(r.status,status,r.text);return r;}
const admin=client(),staff=client(),anon=client(),username=`local.drafts.${Date.now().toString(36)}`;
await expect(admin,'/api/hub',{action:'login',username:'local.test.owner',password:'Only-local-test-2026!'});
const created=await expect(admin,'/api/hub',{action:'createUser',name:'[LOCAL TEST] Draft publisher',username,password:'Local-temporary-2026!',grants:[{pageId,role:'viewer',canPublish:true}]});
await expect(staff,'/api/hub',{action:'login',username,password:'Local-temporary-2026!'});
await expect(staff,`/api/page-tools?view=drafts&pageId=${pageId}`,undefined,428);
await expect(staff,'/api/hub',{action:'changePassword',currentPassword:'Local-temporary-2026!',newPassword:'Local-personal-2026!'});
const image=new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=','base64')],'local.png',{type:'image/png'});
function form(patch={}){const body=new FormData();for(const[k,v]of Object.entries({action:'save-draft',pageId,text:'[LOCAL TEST] Draft with photos',...patch}))body.set(k,String(v));body.append('photos',image);body.append('photos',image);return body;}
const saved=(await expect(staff,'/api/page-tools',form())).data;
assert.equal(saved.revision,1);groups.push('A permitted publisher can persist text and two private R2 photos without any Meta connection');
const list=(await expect(staff,`/api/page-tools?view=drafts&pageId=${pageId}`)).data;
const row=list.drafts.find(d=>d.id===saved.draftId);assert.equal(row.media.length,2);assert.equal(row.text,'[LOCAL TEST] Draft with photos');assert.equal(JSON.stringify(row).includes('drafts/'),false);
const photo=await expect(staff,row.media[0].url);assert.deepEqual(photo.bytes,new Uint8Array(await image.arrayBuffer()));
groups.push('Saved content and both photo bytes can be read back without exposing private bucket keys');
await expect(anon,row.media[0].url,undefined,401);await expect(staff,`/api/page-tools?view=drafts&pageId=${other}`,undefined,403);
await expect(admin,row.media[0].url.replace(`pageId=${pageId}`,`pageId=${other}`),undefined,404);
await expect(staff,'/api/page-tools',form(),403,'https://untrusted.invalid');
groups.push('Authentication, CSRF and Page authorization also protect draft media, lists and writes');
await expect(staff,'/api/page-tools',form({draftId:saved.draftId,revision:1,text:'[LOCAL TEST] Updated'}));
await expect(staff,'/api/page-tools',form({draftId:saved.draftId,revision:1,text:'stale overwrite'}),409);
await expect(staff,row.media[0].url,undefined,409);
const updated=(await expect(staff,`/api/page-tools?view=drafts&pageId=${pageId}`)).data.drafts.find(d=>d.id===saved.draftId);assert.equal(updated.revision,2);assert.equal(updated.text,'[LOCAL TEST] Updated');
groups.push('Revision checks prevent a stale editor from overwriting a newer draft or reading superseded photos');
await expect(staff,`/api/page-tools?view=signals&pageId=${pageId}`,undefined,403);
await expect(staff,'/api/page-tools',{action:'activate-webhook',pageId},403);
await expect(admin,`/api/page-tools?view=signals&pageId=${pageId}`);
await expect(anon,'/api/facebook/webhook?hub.mode=subscribe&hub.verify_token=invalid&hub.challenge=123',undefined,403);
groups.push('Publish-only staff cannot read inbox signals or configure webhooks; invalid verification is rejected');
await expect(admin,'/api/hub',{action:'savePermissions',userId:created.data.userId,grants:[]});
await expect(staff,updated.media[0].url,undefined,403);await expect(staff,`/api/page-tools?view=drafts&pageId=${pageId}`,undefined,403);
groups.push('Revoking a Page immediately blocks stored drafts and photos in an existing session');
console.log(JSON.stringify({passed:groups.length,groups,fixture:'local only'},null,2));
