import test from 'node:test';
import assert from 'node:assert/strict';
import { HubError } from '../lib/meta.mjs';
import { assertPagePermission, socialCapabilities, socialScopes, conversationRecipient, replyWindow } from '../lib/social-policy.mjs';
import { metaWrite, readConversation, readConversations, readPosts, validatePhoto } from '../lib/social-api.mjs';
import { runOutbound } from '../lib/outbound-service.mjs';

const context = { pageId: '12345', userId: 'staff-1', version: 'v25.0', token: 'MOCK_PAGE_TOKEN' };
const page = { status: 'available', connection_status: 'connected', token: 'encrypted-placeholder', scopes: socialScopes, tasks: ['CREATE_CONTENT', 'MESSAGING'] };
const input = (action = 'publish') => ({ action, requestId: crypto.randomUUID(), text: 'Nội dung thử nghiệm', conversationId: action === 'message' ? 't_thread' : undefined });
function repository() {
  const rows = new Map();
  return { rows, async find(id) { return rows.get(id); }, async reserve(identity) { if (rows.has(identity.id)) return false; rows.set(identity.id, { ...identity, status: 'processing' }); return true; }, async finish(identity, status, result) { Object.assign(rows.get(identity.id), { status, result: JSON.stringify(result) }); } };
}
const openConversation = async () => ({ person: { id: '777' }, canReply: true });
test('Page visibility or manager role never implicitly grants publishing or private inbox access', () => {
  for (const role of ['viewer','manager']) for (const permission of ['publish','message']) assert.throws(() => assertPagePermission({ id:'staff-1', owner:0 }, { access_user_id:'staff-1', role, can_publish:0, can_message:0 },permission),e=>e.status===403);
  assert.doesNotThrow(() => assertPagePermission({ id:'staff-1',owner:0 }, { access_user_id:'staff-1',role:'viewer',can_publish:1 },'publish'));
  assert.throws(() => assertPagePermission({ id:'staff-2',owner:0 }, { access_user_id:'staff-1',role:'manager',can_publish:1 },'publish'));
  assert.doesNotThrow(() => assertPagePermission({ id:'owner',owner:1 }, page,'message'));
});
test('Provider permissions, Page tasks, encrypted token and connection status must all be ready', () => {
  assert.equal(socialCapabilities(page).publish.ready,true); assert.equal(socialCapabilities(page).messaging.ready,true);
  for (const patch of [{token:null},{status:'unavailable'},{connection_status:'disconnected'},{tasks:[]}]) { assert.equal(socialCapabilities({...page,...patch}).publish.ready,false); assert.equal(socialCapabilities({...page,...patch}).messaging.ready,false); }
  assert.equal(socialCapabilities({...page,scopes:['pages_show_list','business_management']}).publish.ready,false);
  assert.equal(socialCapabilities({...page,tasks:['CREATE_CONTENT']}).messaging.ready,false);
  assert.equal(socialCapabilities({...page,scopes:'invalid'}).publish.ready,false);
});
test('Conversation ownership is checked and reply recipient comes from Page participants', () => {
  assert.deepEqual(conversationRecipient({participants:{data:[{id:'12345'},{id:'777',name:'Khách thử'}]}},'12345'),{id:'777',name:'Khách thử'});
  assert.throws(()=>conversationRecipient({participants:{data:[{id:'OTHER_PAGE'},{id:'777'}]}},'12345'),e=>e.status===403);
  assert.throws(()=>conversationRecipient({participants:{data:[{id:'12345'},{id:'777'},{id:'888'}]}},'12345'),e=>e.status===422);
});
test('Only a recent inbound message opens the standard 24-hour window, never a Page reply or future timestamp', () => {
  const now=Date.now(), inbound={from:{id:'777'},created_time:new Date(now-1000).toISOString()};
  assert.equal(replyWindow([inbound],'777',now).canReply,true);
  assert.equal(replyWindow([{...inbound,from:{id:'12345'}}],'777',now).canReply,false);
  assert.equal(replyWindow([{...inbound,created_time:new Date(now-86400000).toISOString()}],'777',now).canReply,false);
  assert.equal(replyWindow([{...inbound,created_time:new Date(now+1000).toISOString()}],'777',now).canReply,false);
  assert.equal(replyWindow([],'777',now).canReply,false);
});
test('Graph writes use fixed Meta host, bearer auth and a single POST with no token in URL', async () => {
  let calls=0;
  const result=await metaWrite('v25.0','12345/feed','MOCK_PAGE_TOKEN',{message:'Test',published:true},async(url,options)=>{
    calls++; assert.equal(url,'https://graph.facebook.com/v25.0/12345/feed'); assert.equal(options.headers.Authorization,'Bearer MOCK_PAGE_TOKEN'); assert.equal(options.redirect,'manual'); assert.equal(options.method,'POST'); assert.deepEqual(JSON.parse(options.body),{message:'Test',published:true}); return Response.json({id:'12345_99'});
  });
  assert.equal(calls,1); assert.equal(result.id,'12345_99');
});
test('Uncertain network, malformed and transient Graph responses are never retried', async () => {
  for (const response of [()=>{throw new Error('network');},()=>new Response('bad'),()=>Response.json({error:{is_transient:true}},{status:503})]) {
    let calls=0; await assert.rejects(metaWrite('v25.0','12345/messages','MOCK',{},async()=>{calls++;return response();}),e=>e.kind==='delivery_unknown'); assert.equal(calls,1);
  }
});
test('Graph denial returns a safe error without echoing provider content or credentials', async () => {
  await assert.rejects(metaWrite('v25.0','12345/feed','MOCK',{},async()=>Response.json({error:{code:200,message:'sensitive-placeholder'}},{status:403})),e=>e.status===403&&!e.message.includes('sensitive-placeholder'));
});
test('Conversation membership is checked before any private messages are read', async () => {
  let calls=0;
  await assert.rejects(readConversation(context,'t_other','',async()=>{calls++;return {participants:{data:[{id:'999'},{id:'777'}]}};}),e=>e.status===403);
  assert.equal(calls,1);
});
test('Message projection drops raw recipient details, uses safe attachments, and sorts chronologically', async () => {
  const now=Date.now(); let calls=0;
  const data=await readConversation(context,'t_thread','',async()=>++calls===1?{participants:{data:[{id:'12345'},{id:'777',name:'Khách thử',email:'not-returned'}]}}:{data:[{id:'m2',from:{id:'12345'},message:'Reply',created_time:new Date(now).toISOString()},{id:'m1',from:{id:'777'},message:'Hello',created_time:new Date(now-1000).toISOString(),attachments:{data:[{file_url:'javascript:alert(1)'},{name:'Ảnh',image_data:{url:'https://example.com/a.png'}}]}}]});
  assert.equal(data.canReply,true); assert.deepEqual(data.messages.map(m=>m.id),['m1','m2']); assert.equal(data.messages[0].attachments.length,1); assert.equal(data.messages[1].outgoing,true); assert.equal(data.messages[0].from,undefined);
});
test('Post and conversation lists only expose supported Page content and opaque cursors', async () => {
  const posts=await readPosts(context,'',async(v,path)=>{assert.ok(path.startsWith('12345/published_posts?'));return {data:[{id:'1',from:{id:'999'},message:'other'},{id:'2',from:{id:'12345'},message:'ours',permalink_url:'javascript:alert(1)'}],paging:{next:'https://hostile.invalid?access_token=DO_NOT_FOLLOW',cursors:{after:'safe-cursor'}}};});
  assert.deepEqual(posts.posts.map(p=>p.id),['2']); assert.equal(posts.posts[0].url,null); assert.equal(posts.after,'safe-cursor'); assert.equal(JSON.stringify(posts).includes('DO_NOT_FOLLOW'),false);
  const threads=await readConversations(context,'',async()=>({data:[{id:'t_good',participants:{data:[{id:'12345'},{id:'777',name:'Khách'}]}},{id:'t_bad',participants:{data:[{id:'999'},{id:'888'}]}}]})); assert.deepEqual(threads.conversations.map(t=>t.id),['t_good']);
});
test('Photo uploads enforce content signature, type and 8 MB size', async () => {
  assert.equal(await validatePhoto(null),null);
  assert.ok(await validatePhoto(new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'})));
  await assert.rejects(validatePhoto(new Blob(['not an image'],{type:'image/png'})));
  await assert.rejects(validatePhoto(new Blob(['<svg/>'],{type:'image/svg+xml'})));
  await assert.rejects(validatePhoto(new Blob([new Uint8Array(8*1024*1024+1)],{type:'image/jpeg'})));
});
test('Successful publishing can be replayed without publishing twice; changed user or content cannot reuse a key', async () => {
  const repo=repository(), body=input(); let writes=0;
  const deps={write:async()=>{writes++;return {id:'12345_99'};}};
  assert.equal((await runOutbound(context,body,repo,deps)).postId,'12345_99');
  assert.equal((await runOutbound(context,body,repo,deps)).repeated,true); assert.equal(writes,1);
  await assert.rejects(runOutbound({...context,userId:'staff-2'},body,repo,deps),e=>e.status===409);
  await assert.rejects(runOutbound(context,{...body,text:'changed'},repo,deps),e=>e.status===409); assert.equal(writes,1);
});
test('Concurrent requests sharing a key perform at most one external write', async () => {
  const repo=repository(),body=input(); let writes=0,release;
  const wait=new Promise(resolve=>{release=resolve;});
  const deps={write:async()=>{writes++;await wait;return {id:'12345_99'};}};
  const first=runOutbound(context,body,repo,deps);
  while(!writes) await new Promise(resolve=>setTimeout(resolve,1));
  await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='delivery_unknown'); release(); await first; assert.equal(writes,1);
});
test('Unknown delivery stays blocked after timeout, preventing automatic repeated posts or messages', async () => {
  for(const action of ['publish','message']) {
    const repo=repository(),body=input(action); let writes=0; const deps={conversation:openConversation,write:async()=>{writes++;throw new HubError('unknown',503,'delivery_unknown');}};
    await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='delivery_unknown'); assert.equal(repo.rows.get(body.requestId).status,'unknown');
    await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='delivery_unknown'); assert.equal(writes,1);
  }
});
test('A local storage failure after Facebook success cannot cause a second external write', async () => {
  const repo=repository(),body=input(); repo.finish=async()=>{throw new Error('storage outage');}; let writes=0; const deps={write:async()=>{writes++;return {id:'12345_99'};}};
  await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='delivery_unknown'); await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='delivery_unknown'); assert.equal(writes,1);
});
test('Expired reply window is checked before reservation or sending; client cannot choose recipient or tags', async () => {
  const repo=repository(),body=input('message'); let writes=0;
  await assert.rejects(runOutbound(context,body,repo,{conversation:async()=>({person:{id:'777'},canReply:false}),write:async()=>{writes++;}}),e=>e.kind==='window_closed'); assert.equal(repo.rows.size,0); assert.equal(writes,0);
  const result=await runOutbound(context,{...body,recipient:'999',tag:'HUMAN_AGENT'},repo,{conversation:openConversation,write:async(v,p,t,payload)=>{assert.equal(p,'12345/messages');assert.deepEqual(payload,{messaging_type:'RESPONSE',recipient:{id:'777'},message:{text:body.text}});return {message_id:'m_confirmed'};}}); assert.equal(result.messageId,'m_confirmed');
});
test('Photo publishing uses multipart caption and a file, never arbitrary remote fetch URLs', async () => {
  const repo=repository(),photo=new File([new Uint8Array([137,80,78,71,13,10,26,10])],'local.png',{type:'image/png'});
  const result=await runOutbound(context,{...input(),photo},repo,{write:async(v,p,t,body)=>{assert.equal(p,'12345/photos');assert.ok(body instanceof FormData);assert.equal(body.get('caption'),'Nội dung thử nghiệm');assert.ok(body.get('source') instanceof File);return {id:'567',post_id:'12345_567'};}});assert.equal(result.postId,'12345_567');
});
test('A known provider rejection is recorded as failed and is not silently replayed', async () => {
  const repo=repository(),body=input();let writes=0;const deps={write:async()=>{writes++;throw new HubError('Denied',403,'permission');}};
  await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='permission');assert.equal(repo.rows.get(body.requestId).status,'failed');await assert.rejects(runOutbound(context,body,repo,deps),e=>e.kind==='rejected');assert.equal(writes,1);
});
