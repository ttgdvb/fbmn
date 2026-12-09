import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Miniflare, Response as ProviderResponse } from 'miniflare';

// Run the production transport inside workerd. All outbound calls are handled
// in memory; no Facebook credentials or real external requests are used.
const entry = `import { metaWrite } from '../lib/social-api.mjs';
export default {async fetch(request) {
  const kind = new URL(request.url).searchParams.get('kind');
  let body = kind === 'messages' ? {messaging_type:'RESPONSE',recipient:{id:'777'},message:{text:'LOCAL TEST'}} : {message:'LOCAL TEST',published:true};
  if (kind === 'photos') {body = new FormData();body.set('source',new File([new Uint8Array([137,80,78,71,13,10,26,10])],'image.png',{type:'image/png'}));body.set('caption','LOCAL TEST');body.set('published','true');}
  try {const result = await metaWrite('v25.0','12345/'+kind,'LOCAL_FAKE_TOKEN',body);return Response.json(result);}
  catch (error) {return Response.json({error:error.message,kind:error.kind},{status:error.status||500});}
}};`;
function worker(outboundService) {
  return new Miniflare({
    compatibilityDate:'2026-05-15',
    modules:[{type:'ESModule',path:resolve('tests/worker-social-fixture.mjs'),contents:entry},...['lib/social-api.mjs','lib/meta.mjs','lib/social-policy.mjs'].map(name=>({type:'ESModule',path:resolve(name),contents:readFileSync(name,'utf8')}))],
    outboundService,
  });
}
for (const kind of ['feed','photos','messages']) test(`Cloudflare runtime sends ${kind} once with the expected payload and no real network`, async () => {
  const requests=[];
  const runtime=worker(async request=>{
    assert.equal(request.url,`https://graph.facebook.com/v25.0/12345/${kind}`);
    assert.equal(request.method,'POST');assert.equal(request.headers.get('authorization'),'Bearer LOCAL_FAKE_TOKEN');
    if(kind==='photos') {
      const form=await request.formData(),image=form.get('source');
      assert.equal(form.get('caption'),'LOCAL TEST');assert.equal(form.get('published'),'true');assert.equal(image.type,'image/png');assert.equal(image.size,8);
    } else {
      const body=await request.json();
      if(kind==='feed')assert.deepEqual(body,{message:'LOCAL TEST',published:true});
      else assert.deepEqual(body,{messaging_type:'RESPONSE',recipient:{id:'777'},message:{text:'LOCAL TEST'}});
    }
    requests.push(kind);
    return new ProviderResponse(JSON.stringify(kind==='messages'?{message_id:'m_mock'}:{id:'12345_99'}),{headers:{'content-type':'application/json'}});
  });
  try {
    const response=await runtime.dispatchFetch(`http://localhost/probe?kind=${kind}`),data=await response.json();
    assert.equal(response.status,200,JSON.stringify(data));assert.equal(requests.length,1);
  } finally {await runtime.dispose();}
});
test('Cloudflare runtime never follows a provider redirect or forwards credentials to its destination', async () => {
  let calls=0;
  const runtime=worker(async request=>{calls++;assert.equal(new URL(request.url).hostname,'graph.facebook.com');return new ProviderResponse('',{status:302,headers:{location:'https://untrusted.invalid/collect'}});});
  try {const response=await runtime.dispatchFetch('http://localhost/probe?kind=feed');assert.equal(response.status,503);assert.equal((await response.json()).kind,'delivery_unknown');assert.equal(calls,1);}
  finally {await runtime.dispose();}
});

test('Cloudflare runtime executes actual multi-photo and attachment flows with all provider traffic intercepted',async()=>{
  const calls=[];
  const entry=`import {runOutbound} from '../lib/outbound-service.mjs';
  export default {async fetch(request){
    const action=new URL(request.url).searchParams.get('action'),photo=()=>new File([new Uint8Array([137,80,78,71,13,10,26,10])],'local.png',{type:'image/png'});
    const input=action==='message'?{action,text:'',attachment:photo(),conversationId:'t_local'}:{action:'publish',text:'LOCAL TEST',photos:[photo(),photo()]};input.requestId=crypto.randomUUID();
    const rows=new Map(),repo={async find(id){return rows.get(id);},async reserve(i){rows.set(i.id,{...i,status:'processing'});return true;},async finish(i,status,result){Object.assign(rows.get(i.id),{status,result:JSON.stringify(result)});}};
    try{return Response.json(await runOutbound({pageId:'12345',userId:'local',token:'LOCAL_FAKE_TOKEN',version:'v25.0'},input,repo,{conversation:async()=>({person:{id:'777'},canReply:true})}));}
    catch(e){return Response.json({error:e.message},{status:e.status||500});}
  }};`;
  const runtime=new Miniflare({compatibilityDate:'2026-05-15',modules:[{type:'ESModule',path:resolve('tests/worker-social-fixture.mjs'),contents:entry},...['lib/outbound-service.mjs','lib/social-media.mjs','lib/security.mjs','lib/social-api.mjs','lib/meta.mjs','lib/social-policy.mjs'].map(name=>({type:'ESModule',path:resolve(name),contents:readFileSync(name,'utf8')}))],outboundService:async request=>{
    const path=new URL(request.url).pathname;calls.push(path);
    if(path.endsWith('/photos')){const form=await request.formData();assert.equal(form.get('published'),'false');assert.equal(form.get('source').size,8);return new ProviderResponse(JSON.stringify({id:String(500+calls.length)}));}
    if(path.endsWith('/feed')){const body=await request.json();assert.equal(body.attached_media.length,2);return new ProviderResponse(JSON.stringify({id:'12345_999'}));}
    assert.ok(path.endsWith('/messages'));const form=await request.formData();assert.equal(form.get('filedata').name,'local.png');assert.deepEqual(JSON.parse(form.get('recipient')),{id:'777'});return new ProviderResponse(JSON.stringify({message_id:'m_mock'}));
  }});
  try{
    for(const action of ['publish','message']){const r=await runtime.dispatchFetch('http://localhost/probe?action='+action);assert.equal(r.status,200,await r.text());}
    assert.equal(calls.length,4);
  }finally{await runtime.dispose();}
});

test('Cloudflare executes the real post-mutation service with POST for edits and DELETE for removal, once each',async()=>{
  const calls=[],entry=`import {runPostMutation} from '../lib/post-mutations.mjs';
  export default {async fetch(request){const action=new URL(request.url).searchParams.get('action'),rows=new Map(),repo={async find(id){return rows.get(id);},async reserve(i){rows.set(i.id,{...i,status:'processing'});return true;},async finish(i,status,result){Object.assign(rows.get(i.id),{status,result:JSON.stringify(result)});}},input={action,postId:'12345_99',originalText:'old',text:'new',requestId:crypto.randomUUID()},context={pageId:'12345',userId:'local',version:'v25.0',token:'LOCAL_FAKE_TOKEN'},deps={read:async()=>({id:'12345_99',from:{id:'12345'},message:'old'})};try{await runPostMutation(context,input,repo,deps);return Response.json(await runPostMutation(context,input,repo,deps));}catch(e){return Response.json({error:e.message},{status:e.status||500});}}};`;
  const runtime=new Miniflare({compatibilityDate:'2026-05-15',modules:[{type:'ESModule',path:resolve('tests/worker-post-mutation-fixture.mjs'),contents:entry},...['lib/post-mutations.mjs','lib/security.mjs','lib/social-api.mjs','lib/meta.mjs','lib/social-policy.mjs'].map(name=>({type:'ESModule',path:resolve(name),contents:readFileSync(name,'utf8')}))],outboundService:async request=>{assert.equal(request.url,'https://graph.facebook.com/v25.0/12345_99');assert.equal(request.headers.get('authorization'),'Bearer LOCAL_FAKE_TOKEN');calls.push(request.method);if(request.method==='POST')assert.deepEqual(await request.json(),{message:'new'});else assert.equal(await request.text(),'');return new ProviderResponse(JSON.stringify({success:true}));}});
  try{for(const action of ['edit-post','delete-post']){const r=await runtime.dispatchFetch('http://localhost/probe?action='+action);assert.equal(r.status,200);assert.equal((await r.json()).repeated,true);}assert.deepEqual(calls,['POST','DELETE']);}finally{await runtime.dispose();}
});
