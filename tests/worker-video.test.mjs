import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Miniflare,Response as ProviderResponse} from 'miniflare';
const entry=`import {startVideo,transferVideo,finishVideo} from '../lib/video-service.mjs';
export default{async fetch(){
 const jobs=new Map(),actions=new Map(),repo={actions:{async find(id){return actions.get(id);},async reserve(i){actions.set(i.id,i);return true;},async finish(){}},async get(id){return structuredClone(jobs.get(id));},async create(row){jobs.set(row.id,{...row,updated:'now'});},async claim(id,from,to){const row=jobs.get(id);if(row.state!==from)return false;row.state=to;return true;},async update(id,patch){Object.assign(jobs.get(id),patch);}};
 const context={pageId:'12345',userId:'local',version:'v25.0',token:'LOCAL_FAKE_TOKEN'},id=crypto.randomUUID(),size=2*1024*1024;
 try{await startVideo(context,{requestId:id,name:'local.mp4',size,type:'video/mp4',title:'Local',text:'LOCAL TEST',fingerprint:'a'.repeat(64)},repo);
 for(let row=await repo.get(id);row.startOffset<size;row=await repo.get(id)){const bytes=new Uint8Array(row.endOffset-row.startOffset);if(!row.startOffset)bytes.set([0,0,0,24,102,116,121,112,105,115,111,109]);await transferVideo(context,row,row.startOffset,bytes.buffer,repo);}
 return Response.json(await finishVideo(context,await repo.get(id),repo));}
 catch(e){return Response.json({error:e.message,code:e.kind},{status:e.status||500});}
}};`;
function worker(outboundService){return new Miniflare({compatibilityDate:'2026-05-15',modules:[{type:'ESModule',path:resolve('tests/worker-video-fixture.mjs'),contents:entry},...['lib/video-service.mjs','lib/video-policy.mjs','lib/social-media.mjs','lib/social-api.mjs','lib/social-policy.mjs','lib/security.mjs','lib/meta.mjs'].map(name=>({type:'ESModule',path:resolve(name),contents:readFileSync(name,'utf8')}))],outboundService});}
test('Cloudflare sends video chunks to the fixed Meta video host and distinguishes submission from publication',async()=>{
 const phases=[];const runtime=worker(async request=>{
  assert.equal(request.url,'https://graph-video.facebook.com/v25.0/12345/videos');assert.equal(request.headers.get('authorization'),'Bearer LOCAL_FAKE_TOKEN');assert.equal(request.method,'POST');
  const form=await request.formData(),phase=form.get('upload_phase');phases.push(phase);
  const json=data=>new ProviderResponse(JSON.stringify(data),{headers:{'content-type':'application/json'}});
  if(phase==='start'){assert.equal(form.get('published'),'false');return json({video_id:'777',upload_session_id:'987',start_offset:'0',end_offset:String(1024*1024)});}
  if(phase==='transfer'){const file=form.get('video_file_chunk');assert.equal(file.size,1024*1024);return form.get('start_offset')==='0'?json({start_offset:String(1024*1024),end_offset:String(2*1024*1024)}):json({start_offset:String(2*1024*1024),end_offset:String(2*1024*1024)});}
  assert.equal(phase,'finish');assert.equal(form.get('description'),'LOCAL TEST');assert.equal(form.get('published'),'true');return json({success:true});
 });
 try{const r=await runtime.dispatchFetch('http://localhost/probe'),body=await r.json();assert.equal(r.status,200,JSON.stringify(body));assert.equal(body.state,'submitted');assert.deepEqual(phases,['start','transfer','transfer','finish']);assert.equal(JSON.stringify(body).includes('987'),false);}finally{await runtime.dispose();}
});
test('The video transport also refuses redirects without forwarding the bearer token',async()=>{let calls=0;const runtime=worker(async()=>{calls++;return new ProviderResponse('',{status:302,headers:{location:'https://untrusted.invalid'}});});try{const r=await runtime.dispatchFetch('http://localhost/probe');assert.equal(r.status,502);assert.equal(calls,1);}finally{await runtime.dispose();}});
