import { HubError } from './meta.mjs';
export const randomSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, '0')).join('');
export async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), x => x.toString(16).padStart(2, '0')).join('');
}
export async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bytes = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
export function secureEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0; for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
async function vault(key) {
  if (!/^[0-9a-f]{64}$/i.test(key || '')) throw new HubError('Máy chủ chưa được cấu hình khóa bảo vệ kết nối.', 503);
  return crypto.subtle.importKey('raw', new Uint8Array(key.match(/../g).map(x => parseInt(x, 16))), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encrypt(value, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vault(key), new TextEncoder().encode(value));
  return JSON.stringify({ iv: [...iv], data: [...new Uint8Array(data)] });
}
export async function decrypt(value, key) {
  try { const { iv, data } = JSON.parse(value); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, await vault(key), new Uint8Array(data))); }
  catch { throw new HubError('Không đọc được cấu hình bảo vệ. Vui lòng kiểm tra khóa máy chủ hoặc kết nối lại.', 503); }
}
