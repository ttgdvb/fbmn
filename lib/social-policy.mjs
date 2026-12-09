import { HubError } from './meta.mjs';

export const socialScopes = ['pages_show_list', 'business_management', 'pages_read_engagement', 'pages_manage_posts', 'pages_manage_metadata', 'pages_messaging'];
export const publishScopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
export const messagingScopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_messaging'];
const contentTasks = ['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_MANAGE', 'PROFILE_PLUS_FULL_CONTROL'];
const messageTasks = ['MESSAGE', 'MESSAGING', 'PAGES_MESSAGING', 'MODERATE', 'MANAGE', 'PROFILE_PLUS_MESSAGING', 'PROFILE_PLUS_MODERATE', 'PROFILE_PLUS_MANAGE', 'PROFILE_PLUS_FULL_CONTROL'];
function array(value) { try { const data = typeof value === 'string' ? JSON.parse(value) : value; return Array.isArray(data) ? data : []; } catch { return []; } }
export function socialCapabilities(page) {
  const scopes = array(page.scopes), tasks = array(page.tasks);
  function capability(required, acceptedTasks) {
    const missing = required.filter(s => !scopes.includes(s));
    if (page.status !== 'available' || page.connection_status !== 'connected' || !page.token) return { ready: false, reason: 'Page cần kết nối lại với Facebook.' };
    if (missing.length) return { ready: false, reason: `Cần admin cấp thêm quyền Meta: ${missing.join(', ')}.` };
    if (!tasks.some(task => acceptedTasks.includes(task))) return { ready: false, reason: 'Tài khoản Facebook nguồn chưa có tác vụ phù hợp trên Page.' };
    return { ready: true, reason: '' };
  }
  return { publish: capability(publishScopes, contentTasks), messaging: capability(messagingScopes, messageTasks) };
}
export function assertPagePermission(user, page, permission) {
  if (!page || (!user.owner && (page.access_user_id !== user.id || !page.role || !page[`can_${permission}`]))) throw new HubError('Tài khoản chưa được giao quyền này trên Page.', 403);
}
export function graphObjectId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.:-]{1,250}$/.test(value)) throw new HubError('Mã hội thoại chưa hợp lệ.');
  return value;
}
export function conversationRecipient(conversation, pageId) {
  const participants = conversation?.participants?.data;
  if (!Array.isArray(participants) || !participants.some(p => p.id === pageId)) throw new HubError('Hội thoại không thuộc Page đang chọn.', 403);
  const people = participants.filter(p => p.id !== pageId);
  if (people.length !== 1 || !/^\d+$/.test(people[0].id)) throw new HubError('Chỉ hỗ trợ hội thoại Messenger giữa Page và một người.', 422);
  return { id: people[0].id, name: String(people[0].name || 'Khách hàng').slice(0, 200) };
}
export function replyWindow(messages, recipientId, now = Date.now()) {
  const lastInbound = messages.reduce((latest, m) => m.from?.id === recipientId && Number.isFinite(Date.parse(m.created_time)) ? Math.max(latest, Date.parse(m.created_time)) : latest, 0);
  const expiresAt = lastInbound ? lastInbound + 24 * 60 * 60 * 1000 : null;
  return { canReply: !!expiresAt && lastInbound <= now && now < expiresAt, expiresAt };
}
export function publicHttps(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; }
}
