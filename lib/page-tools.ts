import { database, signedIn, config, secretKey } from './core';
import { decrypt } from './security.mjs';
import { HubError } from './meta.mjs';
import { socialCapabilities, assertPagePermission } from './social-policy.mjs';
import { readPosts, readConversations, readConversation } from './social-api.mjs';
import { runOutbound } from './outbound-service.mjs';
import { runPostMutation } from './post-mutations.mjs';
import { pageActionRepository } from './page-actions.mjs';
import { auditStatement } from './accounts';
import { draftMedia, listDrafts, saveDraft, finishDraft, claimDraft, releaseDraft } from './post-drafts';
import { webhookStatus, activateWebhook } from './messenger-webhook';

type Row = Record<string, any>;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } });
export async function authorizedPage(user: Row, id: unknown, permission: 'publish' | 'message', requireReady = true) {
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new HubError('Chọn Page hợp lệ.');
  const page = await database().prepare('SELECT p.id,p.name,p.status,p.tasks,p.token,c.scopes,c.status AS connection_status,a.user_id AS access_user_id,a.role,a.can_publish,a.can_message FROM pages p JOIN connections c ON c.id=p.connection_id LEFT JOIN page_access a ON a.page_id=p.id AND a.user_id=? WHERE p.id=?').bind(user.id, id).first<Row>();
  assertPagePermission(user, page, permission);
  if (!requireReady) return {pageId:id,userId:user.id,version:'',token:''};
  const availability = socialCapabilities(page)[permission === 'publish' ? 'publish' : 'messaging'];
  if (!availability.ready) throw new HubError(availability.reason, 409, 'not_ready');
  const provider = await config();
  return { pageId: id, userId: user.id, version: provider.graphVersion, token: await decrypt(page!.token, secretKey()) };
}
export async function getPageTools(r: Request) {
  const user = await signedIn(r), params = new URL(r.url).searchParams, view = params.get('view');
  if (!['posts','conversations','messages','drafts','draft-media','signals'].includes(view || '')) throw new HubError('Màn hình chưa hợp lệ.');
  const local = ['drafts','draft-media','signals'].includes(view!);
  const context = await authorizedPage(user, params.get('pageId'), ['posts','drafts','draft-media'].includes(view!) ? 'publish' : 'message', !local);
  if(view==='drafts') return json(await listDrafts(context.pageId));
  if(view==='draft-media') return draftMedia(context.pageId,params);
  if(view==='signals') return json(await webhookStatus(context.pageId));
  const after = params.get('after') || '';
  if (view === 'posts') return json(await readPosts(context, after));
  if (view === 'conversations') return json(await readConversations(context, after));
  const { raw, person, ...thread } = await readConversation(context, params.get('conversationId'), after);
  return json({ ...thread, name: person.name });
}
export async function limitedBody(r: Request, limit: number) {
  if (Number(r.headers.get('content-length') || 0) > limit) throw new HubError('Yêu cầu quá lớn.', 413);
  const reader = r.body?.getReader(); if (!reader) throw new HubError('Chưa có nội dung.');
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > limit) { await reader.cancel(); throw new HubError('Yêu cầu quá lớn.', 413); } chunks.push(value); }
  const bytes = new Uint8Array(size); let position = 0; for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.length; }
  return bytes;
}
export async function postPageTools(r: Request) {
  const user = await signedIn(r);
  // APP_ORIGIN is also enforced by the existing session endpoint. Here use the
  // request origin: hosted dispatch preserves it, and cross-origin forms fail.
  if (r.headers.get('origin') !== new URL(r.url).origin) throw new HubError('Yêu cầu không hợp lệ.', 403);
  const multipart = r.headers.get('content-type')?.startsWith('multipart/form-data');
  const bytes = await limitedBody(r, multipart ? 26 * 1024 * 1024 : 100000);
  let input: Row;
  try {
    if (multipart) {
      const form = await new Response(bytes, { headers: { 'content-type': r.headers.get('content-type')! } }).formData();
      input = Object.fromEntries(form);
      input.photos = form.getAll('photos');
    } else {
      input = JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch (e) { if (e instanceof HubError) throw e; throw new HubError('Nội dung yêu cầu chưa hợp lệ.'); }
  if (!input || !['publish','message','save-draft','activate-webhook','edit-post','delete-post'].includes(input.action)) throw new HubError('Tác vụ chưa hợp lệ.');
  const permission = ['publish','save-draft','edit-post','delete-post'].includes(input.action) ? 'publish' : 'message';
  if(input.action==='activate-webhook' && !user.owner) throw new HubError('Chỉ admin được bật webhook.',403);
  const context = await authorizedPage(user, input.pageId, permission,input.action!=='save-draft');
  if(input.action==='save-draft') return json(await saveDraft(context,input));
  if(input.action==='activate-webhook') return json(await activateWebhook(context,new URL(r.url).origin));
  const repository = pageActionRepository(database(), user, context.pageId, auditStatement);
  if(['edit-post','delete-post'].includes(input.action)){
    const result=await runPostMutation(context,input,repository);
    if(input.action==='delete-post'){try{await database().prepare("UPDATE post_drafts SET status='deleted',updated=? WHERE page_id=? AND post_id=?").bind(new Date().toISOString(),context.pageId,result.postId).run();}catch{return json({...result,draftSync:false});}}
    return json(result);
  }
  const hasDraft=input.action==='publish' && !!input.draftId;
  let claimed=false;
  if(hasDraft && !await repository.find(input.requestId)) {await claimDraft(context.pageId,input);claimed=true;}
  let result;
  try {result=await runOutbound(context,input,repository);}
  catch(error){if(claimed && error instanceof HubError && error.kind!=='delivery_unknown'){try{await releaseDraft(context.pageId,input);}catch{console.error('draft_release_failed');}}throw error;}
  if(input.action==='publish') {try{await finishDraft(context.pageId,input,result);}catch{console.error('draft_status_update_failed');return json({...result,draftSync:false});}}
  return json(result);
}
export function pageToolsError(error: unknown) {
  return error instanceof HubError ? json({ error: error.message, code: error.kind, uncertain: error.kind === 'delivery_unknown' }, error.status) : json({ error: 'Chưa xử lý được yêu cầu. Vui lòng thử tải lại.', code: 'server' }, 500);
}
