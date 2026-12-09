import { HubError } from './meta.mjs';
import { digest } from './security.mjs';
import { metaWrite, readConversation } from './social-api.mjs';
import { validatePhotos, validateAttachment, blobHash, scheduledTime } from './social-media.mjs';

// reserve() is backed by a unique database insert. No external write is retried.
export async function runOutbound(context, input, repository, { write = metaWrite, conversation = readConversation } = {}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId || '')) throw new HubError('Mã yêu cầu chưa hợp lệ. Tải lại biểu mẫu.');
  if (!['publish', 'message'].includes(input.action)) throw new HubError('Tác vụ chưa hợp lệ.');
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  const photos = input.action === 'publish' ? await validatePhotos(input.photos?.length ? input.photos : (input.photo ? [input.photo] : [])) : [];
  const attachment = input.action === 'message' ? await validateAttachment(input.attachment) : null;
  if ((!text && !photos.length && !attachment) || text.length > (input.action === 'message' ? 2000 : 20000)) throw new HubError(input.action === 'message' ? 'Nhập tin nhắn tối đa 2.000 ký tự hoặc chọn một ảnh/tệp.' : 'Bài viết cần nội dung hoặc ảnh, tối đa 20.000 ký tự.');
  if (attachment && text) throw new HubError('Mỗi lần gửi chữ hoặc một ảnh/tệp. Gửi phần chữ riêng trước hoặc sau tệp.');
  const schedule = input.action === 'publish' ? (input.scheduledAt ? Number(input.scheduledAt) : null) : null;
  const photoHashes = []; for (const photo of photos) photoHashes.push(await blobHash(photo));
  const hash = await digest(JSON.stringify({ action: input.action, text, photoHashes, attachment: attachment ? { hash: await blobHash(attachment.file), name: attachment.name, type: attachment.type } : null, scheduledAt: schedule, conversationId: input.conversationId || '', draftId:input.draftId || '', revision:Number(input.revision) || null }));
  const identity = { id: input.requestId, userId: context.userId, pageId: context.pageId, kind: input.action, hash };
  const existing = await repository.find(identity.id);
  function previous(row) {
    if (row.userId !== identity.userId || row.pageId !== identity.pageId || row.kind !== identity.kind || row.hash !== hash) throw new HubError('Mã yêu cầu đã được dùng cho nội dung khác.', 409);
    if (row.status === 'succeeded') return { ...JSON.parse(row.result), repeated: true };
    if (row.status === 'failed') throw new HubError('Yêu cầu trước đã bị từ chối. Kiểm tra lỗi và tạo yêu cầu mới.', 409, 'rejected');
    throw new HubError('Yêu cầu đã được ghi nhận nhưng chưa xác nhận kết quả. Kiểm tra Facebook trước khi gửi lại.', 409, 'delivery_unknown');
  }
  if (existing) return previous(existing);
  const scheduledAt = scheduledTime(schedule);
  let recipient;
  if (input.action === 'message') {
    const thread = await conversation(context, input.conversationId);
    if (!thread.canReply) throw new HubError('Đã ngoài cửa sổ trả lời 24 giờ hoặc chưa có tin nhắn gần đây từ khách. Chờ khách nhắn lại.', 422, 'window_closed');
    recipient = thread.person.id;
  }
  const reserved = await repository.reserve(identity);
  if (!reserved) return previous(await repository.find(identity.id));
  try {
    let result;
    if (input.action === 'message') {
      let body = { messaging_type: 'RESPONSE', recipient: { id: recipient }, message: { text } };
      if (attachment) {
        body = new FormData(); body.set('messaging_type','RESPONSE'); body.set('recipient',JSON.stringify({id:recipient}));
        body.set('message',JSON.stringify({attachment:{type:attachment.type,payload:{is_reusable:false}}}));
        body.set('filedata',attachment.file,attachment.name);
      }
      const sent = await write(context.version, `${context.pageId}/messages`, context.token, body);
      if (typeof sent.message_id !== 'string' || !sent.message_id) throw new HubError('Facebook chưa trả mã xác nhận tin nhắn. Kiểm tra hộp thư trước khi gửi lại.', 503, 'delivery_unknown');
      result = { ok: true, messageId: sent.message_id };
    } else {
      let body = { message: text, published: !scheduledAt }, endpoint = 'feed';
      if (scheduledAt) body.scheduled_publish_time = scheduledAt;
      const singleImmediate = photos.length === 1 && !scheduledAt;
      if (singleImmediate) { const photo = photos[0]; body = new FormData(); body.set('source', photo, photo.type === 'image/png' ? 'image.png' : 'image.jpg'); body.set('caption', text); body.set('published', 'true'); endpoint = 'photos'; }
      else if (photos.length) {
        const attached = [];
        for (const photo of photos) {
          const upload = new FormData(); upload.set('source',photo,photo.type === 'image/png' ? 'image.png' : 'image.jpg'); upload.set('published','false');
          const saved = await write(context.version,`${context.pageId}/photos`,context.token,upload);
          if (typeof saved.id !== 'string' || !/^\d+$/.test(saved.id)) throw new HubError('Chưa xác nhận tải ảnh. Kiểm tra Facebook trước khi thử lại.',503,'delivery_unknown');
          attached.push({media_fbid:saved.id});
        }
        body.attached_media = attached;
      }
      const posted = await write(context.version, `${context.pageId}/${endpoint}`, context.token, body);
      const postId = singleImmediate ? posted.post_id || posted.id : posted.id;
      if (typeof postId !== 'string' || !/^[0-9_]+$/.test(postId)) throw new HubError('Facebook chưa trả mã xác nhận bài viết. Kiểm tra Page trước khi đăng lại.', 503, 'delivery_unknown');
      result = { ok: true, postId, url: `https://www.facebook.com/${postId}`, scheduledAt: scheduledAt ? scheduledAt*1000 : null };
    }
    await repository.finish(identity, 'succeeded', result);
    return result;
  } catch (error) {
    const uncertain = !(error instanceof HubError) || error.kind === 'delivery_unknown';
    try { await repository.finish(identity, uncertain ? 'unknown' : 'failed', null); } catch { /* A processing row also blocks a duplicate after a storage outage. */ }
    if (!(error instanceof HubError)) throw new HubError('Chưa xác nhận được kết quả. Kiểm tra trực tiếp trên Facebook trước khi gửi lại.', 503, 'delivery_unknown');
    throw error;
  }
}
