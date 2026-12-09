import { HubError, metaRequest, validateVersion } from './meta.mjs';
import { conversationRecipient, graphObjectId, publicHttps, replyWindow } from './social-policy.mjs';

export async function metaWrite(version, path, token, body, fetcher = fetch) {
  return graphWrite('graph.facebook.com',version,path,token,body,fetcher);
}
export async function metaVideoWrite(version,path,token,body,fetcher=fetch) {
  return graphWrite('graph-video.facebook.com',version,path,token,body,fetcher);
}
export async function metaDelete(version,path,token,fetcher=fetch) {
  return graphWrite('graph.facebook.com',version,path,token,undefined,fetcher,'DELETE');
}
async function graphWrite(host,version,path,token,body,fetcher,method='POST') {
  validateVersion(version);
  let response, data, phase = 'fetch';
  try {
    response = await fetcher(`https://${host}/${version}/${path}`, {
      // Workers supports manual/follow only. Never forward the Page credential
      // to a redirect destination, and never automatically repeat a write.
      method, redirect: 'manual', headers: { Authorization: `Bearer ${token}`, ...(body===undefined||body instanceof FormData ? {} : { 'content-type': 'application/json' }) },
      ...(body===undefined?{}:{body:body instanceof FormData ? body : JSON.stringify(body)}), signal: AbortSignal.timeout(30000),
    });
    if (response.status >= 300 && response.status < 400) throw new HubError('Facebook chưa xác nhận kết quả. Kiểm tra trực tiếp trên Facebook trước khi gửi lại.', 503, 'delivery_unknown');
    phase = 'response_json';
    data = await response.json();
  } catch (error) {
    if (error instanceof HubError) throw error;
    console.error('meta_write_transport_failure', { phase, errorName: error instanceof Error ? error.name : 'UnknownError' });
    throw new HubError('Chưa xác định Facebook đã nhận yêu cầu hay chưa. Kiểm tra trực tiếp trên Facebook trước khi gửi lại.', 503, 'delivery_unknown');
  }
  if (!response.ok || data.error) {
    const code = data.error?.code;
    if (data.error?.is_transient || response.status >= 500) throw new HubError('Facebook chưa xác nhận kết quả. Kiểm tra trực tiếp trên Facebook trước khi gửi lại.', 503, 'delivery_unknown');
    if (code === 190) throw new HubError('Kết nối Facebook đã hết hiệu lực. Cần admin kết nối lại.', 409, 'token');
    if (code === 10 || code === 200) throw new HubError('Meta chưa cho phép tác vụ này. Admin cần kiểm tra quyền ứng dụng, quyền Page và mức truy cập đã được duyệt.', 403, 'permission');
    if ([4, 17, 32, 613, 80001].includes(code)) throw new HubError('Facebook đang giới hạn tần suất. Vui lòng thử lại sau.', 429, 'provider');
    if (code === 551) throw new HubError('Hiện không thể gửi tin nhắn cho người này trên Facebook.', 422, 'provider');
    throw new HubError(`Facebook từ chối tác vụ${Number.isInteger(code) ? ` (mã ${code})` : ''}. Kiểm tra nội dung, quyền và chính sách Meta.`, 422, 'provider');
  }
  return data;
}
export function pageCursor(result) {
  const after = result.paging?.cursors?.after;
  return result.paging?.next && typeof after === 'string' && after.length <= 2048 ? after : null;
}
export function cursorParams(after, fields, limit) {
  const params = new URLSearchParams({ fields, limit: String(limit) });
  if (after) {
    if (typeof after !== 'string' || after.length > 2048) throw new HubError('Con trỏ dữ liệu chưa hợp lệ.');
    params.set('after', after);
  }
  return params;
}
export function messageProjection(message, pageId) {
  const attachments = (message.attachments?.data || []).slice(0, 10).map(a => ({
    name: typeof a.name === 'string' ? a.name.slice(0, 200) : 'Tệp đính kèm',
    type: String(a.mime_type || '').startsWith('image/') || a.image_data ? 'image' : 'file',
    url: publicHttps(a.image_data?.url || a.video_data?.url || a.file_url || a.url),
  })).filter(a => a.url);
  return { id: String(message.id), text: String(message.message || ''), created: message.created_time, outgoing: message.from?.id === pageId, attachments };
}
export async function readPosts(context, after = '', read = metaRequest) {
  const params = cursorParams(after, 'id,message,created_time,permalink_url,full_picture,from{id}', 15);
  const result = await read(context.version, `${context.pageId}/published_posts?${params}`, context.token);
  if (!Array.isArray(result.data)) throw new HubError('Facebook chưa trả danh sách bài viết hợp lệ.', 502);
  return { posts: result.data.filter(p => p.from?.id === context.pageId).map(p => ({ id: String(p.id), text: String(p.message || ''), created: p.created_time, url: publicHttps(p.permalink_url), image: publicHttps(p.full_picture) })), after: pageCursor(result) };
}
export async function readConversations(context, after = '', read = metaRequest) {
  const params = cursorParams(after, 'id,updated_time,unread_count,participants{id,name}', 25);
  params.set('platform', 'messenger');
  let result;
  try { result = await read(context.version, `${context.pageId}/conversations?${params}`, context.token); }
  catch(error) { if(!(error instanceof HubError&&error.providerCode===100))throw error;params.set('fields','id,updated_time,participants{id,name}');result=await read(context.version,`${context.pageId}/conversations?${params}`,context.token); }
  if (!Array.isArray(result.data)) throw new HubError('Facebook chưa trả danh sách hội thoại hợp lệ.', 502);
  const conversations = [];
  for (const item of result.data) {
    try { const person = conversationRecipient(item, context.pageId); conversations.push({ id: graphObjectId(item.id), name: person.name, updated: item.updated_time, unread: Number.isSafeInteger(item.unread_count)&&item.unread_count>=0?item.unread_count:null }); } catch { /* Do not expose an unrelated or unsupported thread. */ }
  }
  return { conversations, after: pageCursor(result) };
}
export async function readConversation(context, conversationId, after = '', read = metaRequest) {
  const id = graphObjectId(conversationId);
  const conversation = await read(context.version, `${encodeURIComponent(id)}?fields=id,participants{id,name}`, context.token);
  const person = conversationRecipient(conversation, context.pageId);
  const params = cursorParams(after, 'id,message,created_time,from{id},attachments', 50);
  const result = await read(context.version, `${encodeURIComponent(id)}/messages?${params}`, context.token);
  if (!Array.isArray(result.data)) throw new HubError('Facebook chưa trả danh sách tin nhắn hợp lệ.', 502);
  return { person, raw: result.data, messages: result.data.map(m => messageProjection(m, context.pageId)).sort((a,b) => Date.parse(a.created) - Date.parse(b.created)), after: pageCursor(result), ...replyWindow(result.data, person.id) };
}
export async function validatePhoto(photo) {
  if (!(photo instanceof Blob) || !photo.size) return null;
  if (photo.size > 8 * 1024 * 1024 || !['image/jpeg', 'image/png'].includes(photo.type)) throw new HubError('Chọn một ảnh JPG hoặc PNG, tối đa 8 MB.');
  const header = new Uint8Array(await photo.slice(0, 8).arrayBuffer());
  const valid = photo.type === 'image/jpeg' ? header[0] === 255 && header[1] === 216 && header[2] === 255 : [137,80,78,71,13,10,26,10].every((n,i) => header[i] === n);
  if (!valid) throw new HubError('Nội dung tệp không khớp định dạng ảnh đã chọn.');
  return photo;
}
