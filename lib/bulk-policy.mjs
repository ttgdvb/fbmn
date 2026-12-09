import {HubError} from './meta.mjs';
import {scheduledTime,MAX_PHOTOS,MAX_PHOTO_TOTAL} from './social-media.mjs';
import {videoInput} from './video-policy.mjs';
export const BULK_VIDEO_PART=8*1024*1024,BULK_TTL=7*86400000;
export function batchInput(input){
  const ids=input.pageIds;if(!Array.isArray(ids)||!ids.length||ids.length>50||ids.some(id=>typeof id!=='string'||!/^\d+$/.test(id))||new Set(ids).size!==ids.length)throw new HubError('Chọn từ 1 đến 50 Page, không trùng nhau.');
  if(!['photos','video'].includes(input.kind)||!Array.isArray(input.files))throw new HubError('Chọn bài chữ/ảnh hoặc video.');
  const text=typeof input.text==='string'?input.text.trim():'',title=typeof input.title==='string'?input.title.trim():'';
  if(text.length>20000||title.length>150)throw new HubError('Nội dung tối đa 20.000 ký tự, tiêu đề video tối đa 150 ký tự.');
  if(input.files.some(f=>!f||typeof f!=='object'||Array.isArray(f)))throw new HubError('Thông tin tệp chưa hợp lệ.');
  const files=input.files.map(f=>({name:String(f.name||'').replace(/[\r\n\x00-\x1f/\\]/g,'_').slice(0,180),size:Number(f.size),type:String(f.type||''),hash:String(f.hash||'')}));
  if(input.kind==='video'){
    if(files.length!==1)throw new HubError('Chọn một video cho đợt đăng.');
    const v=videoInput({...files[0],fingerprint:files[0].hash,text,title,scheduledAt:input.scheduledAt});files[0].type=v.type;
  }else{
    if(files.length>MAX_PHOTOS||files.reduce((n,f)=>n+f.size,0)>MAX_PHOTO_TOTAL||files.some(f=>!Number.isSafeInteger(f.size)||f.size<1||f.size>8*1024*1024||!['image/jpeg','image/png'].includes(f.type)||!/^[a-f0-9]{64}$/i.test(f.hash)))throw new HubError('Tối đa 10 ảnh JPG/PNG, mỗi ảnh 8 MB và tổng 24 MB.');
    if(!text&&!files.length)throw new HubError('Nhập nội dung hoặc chọn ảnh.');
    scheduledTime(input.scheduledAt);
  }
  return {pageIds:[...ids].sort(),payload:{kind:input.kind,text,title,files,scheduledAt:input.scheduledAt?Number(input.scheduledAt):null}};
}
export function targetView(t){return {id:t.id,pageId:t.page_id,name:t.page_name,state:t.status,result:t.result?JSON.parse(t.result):null,error:t.error,attempts:t.attempts};}
export function bulkSummary(targets){const result={total:targets.length,succeeded:0,failed:0,unknown:0,pending:0,uploading:0,processing:0,forbidden:0};for(const t of targets){if(Object.hasOwn(result,t.status))result[t.status]++;}return result;}
