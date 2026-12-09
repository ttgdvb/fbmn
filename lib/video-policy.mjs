import { HubError } from './meta.mjs';
import { scheduledTime } from './social-media.mjs';
export const MAX_VIDEO_BYTES=512*1024*1024,MAX_VIDEO_CHUNK=16*1024*1024;
export function videoInput(input) {
  const name=String(input.name||'').replace(/[\r\n\x00-\x1f/\\]/g,'_').slice(0,180),size=Number(input.size),type=String(input.type||'');
  if(!Number.isSafeInteger(size)||size<12||size>MAX_VIDEO_BYTES||!/\.(mp4|mov)$/i.test(name)||!['video/mp4','video/quicktime',''].includes(type))throw new HubError('Chọn một video MP4 hoặc MOV, tối đa 512 MB.');
  const text=typeof input.text==='string'?input.text.trim():'',title=typeof input.title==='string'?input.title.trim():'';
  if(text.length>20000||title.length>150)throw new HubError('Mô tả tối đa 20.000 ký tự, tiêu đề tối đa 150 ký tự.');
  if(!/^[a-f0-9]{64}$/i.test(input.fingerprint||''))throw new HubError('Chưa xác nhận tệp video. Hãy chọn lại video.');
  scheduledTime(input.scheduledAt);
  return {name,size,type:type||(/\.mov$/i.test(name)?'video/quicktime':'video/mp4'),text,title,fingerprint:input.fingerprint,scheduledAt:input.scheduledAt?Number(input.scheduledAt):null};
}
export function videoOffsets(data,size,previous=-1) {
  const start=Number(data.start_offset),end=Number(data.end_offset);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>size||end-start>MAX_VIDEO_CHUNK||start<=previous||(start===end&&start!==size))throw new HubError('Meta trả vị trí tải video chưa hợp lệ. Chưa gửi lệnh xuất bản.',502,'upload_failed');
  return {startOffset:start,endOffset:end};
}
export function videoSignature(bytes) {
  if(bytes.length<12||String.fromCharCode(...bytes.slice(4,8))!=='ftyp')throw new HubError('Nội dung tệp không phải video MP4/MOV được hỗ trợ.');
}
export function uploadId(value) {
  if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))throw new HubError('Mã tải video chưa hợp lệ.');return value;
}
export function videoProjection(row) {
  return {id:row.id,name:row.payload.name,title:row.payload.title,size:row.fileSize,state:row.state,uploaded:row.startOffset,nextOffset:row.endOffset,scheduledAt:row.payload.scheduledAt,updated:row.updated,videoId:row.videoId,url:row.videoId?`https://www.facebook.com/watch/?v=${row.videoId}`:null};
}
