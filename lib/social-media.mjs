import { HubError } from './meta.mjs';
import { validatePhoto } from './social-api.mjs';

export const MAX_PHOTOS = 10, MAX_PHOTO_TOTAL = 24 * 1024 * 1024;
export async function validatePhotos(input) {
  const photos = (input || []).filter(p => p instanceof Blob && p.size);
  if (photos.length > MAX_PHOTOS || photos.reduce((n,p) => n + p.size, 0) > MAX_PHOTO_TOTAL) throw new HubError('Tối đa 10 ảnh, tổng dung lượng 24 MB.');
  for (const photo of photos) await validatePhoto(photo);
  return photos;
}
export async function validateAttachment(file) {
  if (!(file instanceof Blob) || !file.size) return null;
  if (file.size > 8 * 1024 * 1024) throw new HubError('Ảnh/tệp Messenger tối đa 8 MB.');
  const name = String(file.name || '').replace(/[\r\n\x00-\x1f/\\]/g, '_').slice(0,180), ext = name.split('.').pop()?.toLowerCase();
  if (['jpg','jpeg','png'].includes(ext)) {
    const expected = ext === 'png' ? 'image/png' : 'image/jpeg';
    if (file.type !== expected) throw new HubError('Định dạng ảnh chưa hợp lệ.');
    await validatePhoto(file); return { file, name, type: 'image' };
  }
  const head = new Uint8Array(await file.slice(0,8).arrayBuffer());
  const allowed = ext === 'pdf' ? String.fromCharCode(...head.slice(0,5)) === '%PDF-'
    : ['docx','xlsx'].includes(ext) ? head[0] === 80 && head[1] === 75 && head[2] === 3 && head[3] === 4
    : ext === 'txt' ? !new Uint8Array(await file.arrayBuffer()).some(n => n === 0) : false;
  if (!allowed) throw new HubError('Chọn JPG, PNG, PDF, DOCX, XLSX hoặc TXT có định dạng hợp lệ.');
  return { file, name, type: 'file' };
}
export function scheduledTime(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return null;
  const time = Number(value);
  if (!Number.isSafeInteger(time) || time < now + 11*60*1000 || time > now + 75*86400000) throw new HubError('Chọn lịch đăng từ 11 phút đến 75 ngày tới.');
  return Math.floor(time / 1000);
}
export async function blobHash(blob) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), x => x.toString(16).padStart(2,'0')).join('');
}
