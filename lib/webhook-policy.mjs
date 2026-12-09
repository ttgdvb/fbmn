import { HubError } from './meta.mjs';
export async function verifyWebhook(bytes, signature, secret) {
  if (typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const expected = Uint8Array.from(signature.slice(7).match(/../g),x=>parseInt(x,16));
  return crypto.subtle.verify('HMAC',key,expected,bytes);
}
export function eventPages(body) {
  if (body?.object !== 'page' || !Array.isArray(body.entry) || body.entry.length > 1000) throw new HubError('Webhook chưa hợp lệ.');
  return [...new Set(body.entry.filter(e=>/^\d+$/.test(e.id) && (Array.isArray(e.messaging) || Array.isArray(e.changes) || Array.isArray(e.standby))).map(e=>e.id))];
}
