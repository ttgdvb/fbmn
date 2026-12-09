import test from 'node:test';
import assert from 'node:assert/strict';
import { runOutbound } from '../lib/outbound-service.mjs';
import { validateAttachment,validatePhotos,scheduledTime } from '../lib/social-media.mjs';
import { verifyWebhook,eventPages } from '../lib/webhook-policy.mjs';
import { HubError } from '../lib/meta.mjs';
const context={pageId:'12345',userId:'staff',version:'v25.0',token:'MOCK'};
const png=()=>new File([new Uint8Array([137,80,78,71,13,10,26,10])],'image.png',{type:'image/png'});
const input=()=>({action:'publish',requestId:crypto.randomUUID(),text:'LOCAL TEST'});
function repository(){const rows=new Map();return {rows,async find(id){return rows.get(id);},async reserve(i){if(rows.has(i.id))return false;rows.set(i.id,{...i,status:'processing'});return true;},async finish(i,status,result){Object.assign(rows.get(i.id),{status,result:JSON.stringify(result)});}};}
test('Multi-photo publication uploads every photo unpublished, then publishes exactly one feed post',async()=>{
 const repo=repository(),calls=[],body={...input(),photos:[png(),png()]};
 const deps={write:async(v,path,t,payload)=>{calls.push({path,payload});return path.endsWith('/photos')?{id:String(500+calls.length)}:{id:'12345_999'};}};
 const result=await runOutbound(context,body,repo,deps);
 assert.equal(result.postId,'12345_999');assert.equal(calls.length,3);
 for(const c of calls.slice(0,2)){assert.equal(c.path,'12345/photos');assert.equal(c.payload.get('published'),'false');}
 assert.deepEqual(calls[2].payload,{message:'LOCAL TEST',published:true,attached_media:[{media_fbid:'501'},{media_fbid:'502'}]});
 await runOutbound(context,body,repo,deps);assert.equal(calls.length,3);
});
test('A failed photo upload never creates a partial public album or silently retries it',async()=>{
 let calls=0;const repo=repository(),body={...input(),photos:[png(),png()]};
 await assert.rejects(runOutbound(context,body,repo,{write:async(v,path)=>{calls++;assert.equal(path,'12345/photos');if(calls===2)throw new HubError('denied',403,'permission');return {id:'501'};}}));
 assert.equal(calls,2);assert.equal(repo.rows.get(body.requestId).status,'failed');
});
test('Schedules are delegated to Meta and use unpublished photos and a future feed timestamp',async()=>{
 const at=Date.now()+3600000,calls=[];
 const result=await runOutbound(context,{...input(),photos:[png()],scheduledAt:at},repository(),{write:async(v,path,t,payload)=>{calls.push({path,payload});return path.endsWith('/photos')?{id:'501'}:{id:'12345_999'};}});
 assert.equal(calls[0].payload.get('published'),'false');assert.equal(calls[1].payload.published,false);assert.equal(calls[1].payload.scheduled_publish_time,Math.floor(at/1000));assert.equal(result.scheduledAt,Math.floor(at/1000)*1000);
});
test('Past, too close, malformed and excessively distant schedules fail before writes',()=>{
 const now=1000000000000;for(const at of [now,now+600000,now+76*86400000,'bad'])assert.throws(()=>scheduledTime(at,now));
 assert.equal(scheduledTime(now+3600000,now),Math.floor((now+3600000)/1000));assert.equal(scheduledTime(null),null);
});
test('Attachment messages contain only the server-resolved recipient and actual multipart file',async()=>{
 for(const attachment of [png(),new File(['%PDF-1.7\nLOCAL TEST'],'school.pdf',{type:'application/pdf'})]){
  let calls=0;const result=await runOutbound(context,{...input(),action:'message',text:'',conversationId:'t_thread',attachment,recipient:'999'},repository(),{conversation:async()=>({person:{id:'777'},canReply:true}),write:async(v,path,t,form)=>{calls++;assert.equal(path,'12345/messages');assert.equal(form.get('messaging_type'),'RESPONSE');assert.deepEqual(JSON.parse(form.get('recipient')),{id:'777'});assert.equal(JSON.parse(form.get('message')).attachment.type,attachment.type.startsWith('image/')?'image':'file');assert.equal(await form.get('filedata').text(),await attachment.text());return {message_id:'m_local'};}});
  assert.equal(result.messageId,'m_local');assert.equal(calls,1);
 }
});
test('Attachments cannot bypass the reply window, mix with text or masquerade as permitted formats',async()=>{
 const attachment=png();let calls=0;const deps={conversation:async()=>({canReply:false,person:{id:'777'}}),write:async()=>{calls++;}};
 await assert.rejects(runOutbound(context,{...input(),action:'message',text:'',attachment},repository(),deps),e=>e.kind==='window_closed');
 await assert.rejects(runOutbound(context,{...input(),action:'message',attachment},repository(),deps));assert.equal(calls,0);
 for(const f of [new File(['notpdf'],'bad.pdf'),new File(['MZ'],'bad.exe'),new File(['bad'],'bad.png',{type:'image/png'}),new File([new Uint8Array(8*1024*1024+1)],'big.txt')])await assert.rejects(validateAttachment(f));
 await assert.rejects(validatePhotos(Array.from({length:11},png)));
});
test('A webhook requires an HMAC over the exact body, and projects only Page IDs',async()=>{
 const body={object:'page',entry:[{id:'12345',messaging:[{message:{text:'PRIVATE TEXT'},sender:{id:'PRIVATE SENDER'}}]},{id:'12345',changes:[]}]},bytes=new TextEncoder().encode(JSON.stringify(body)),secret='LOCAL TEST SECRET';
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const hex=Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,bytes)),n=>n.toString(16).padStart(2,'0')).join('');
 assert.equal(await verifyWebhook(bytes,'sha256='+hex,secret),true);assert.equal(await verifyWebhook(new TextEncoder().encode('{}'),'sha256='+hex,secret),false);assert.equal(await verifyWebhook(bytes,null,secret),false);
 assert.deepEqual(eventPages(body),['12345']);assert.throws(()=>eventPages({object:'user',entry:[]}));assert.equal(JSON.stringify(eventPages(body)).includes('PRIVATE'),false);
});
