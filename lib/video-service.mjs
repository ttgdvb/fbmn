import { HubError } from './meta.mjs';
import { digest } from './security.mjs';
import { metaVideoWrite } from './social-api.mjs';
import { scheduledTime } from './social-media.mjs';
import { videoInput,videoOffsets,videoSignature,uploadId,videoProjection } from './video-policy.mjs';
const form=(values)=>{const body=new FormData();for(const [key,value]of Object.entries(values))body.set(key,String(value));return body;};
export async function startVideo(context,input,repo,write=metaVideoWrite) {
  const id=uploadId(input.requestId),payload=videoInput(input),hash=await digest(JSON.stringify(payload));
  const identity={id,userId:context.userId,pageId:context.pageId,kind:'video',hash};
  const existing=await repo.actions.find(id);
  if(existing){if(existing.userId!==context.userId||existing.pageId!==context.pageId||existing.kind!=='video'||existing.hash!==hash)throw new HubError('Mã tải đã dùng cho nội dung khác.',409);const row=await repo.get(id);if(row)return videoProjection(row);throw new HubError('Lượt tải trước chưa rõ kết quả khởi tạo. Kiểm tra trước khi tạo lượt mới.',409,'upload_failed');}
  if(!await repo.actions.reserve(identity))throw new HubError('Lượt tải đang được khởi tạo ở màn khác.',409,'upload_failed');
  await repo.create({id,userId:context.userId,pageId:context.pageId,payload,fileSize:payload.size,state:'starting',startOffset:0,endOffset:0,expires:Date.now()+6*3600000});
  try{
    const result=await write(context.version,`${context.pageId}/videos`,context.token,form({upload_phase:'start',file_size:payload.size,published:false}));
    if(!/^\d+$/.test(result.upload_session_id||'')||!/^\d+$/.test(result.video_id||''))throw new HubError('Meta chưa trả phiên tải video hợp lệ.',502,'upload_failed');
    const offsets=videoOffsets(result,payload.size);
    if(offsets.startOffset!==0)throw new HubError('Meta trả vị trí bắt đầu video chưa hợp lệ.',502,'upload_failed');
    await repo.update(id,{...offsets,session:result.upload_session_id,videoId:result.video_id,state:'uploading'});
    return videoProjection(await repo.get(id));
  }catch(error){await repo.update(id,{state:'failed'});await repo.actions.finish(identity,'failed',null);if(error instanceof HubError&&['permission','token','provider'].includes(error.kind))throw error;throw new HubError('Chưa khởi tạo được lượt tải video; chưa gửi lệnh xuất bản. Có thể tạo lượt tải mới.',502,'upload_failed');}
}
export async function transferVideo(context,row,offset,bytes,repo,write=metaVideoWrite) {
  if(row.state!=='uploading'||Date.now()>row.expires)throw new HubError('Lượt tải không sẵn sàng hoặc đã hết hạn. Tạo lượt tải mới.',409,'upload_failed');
  if(offset!==row.startOffset||bytes.byteLength!==row.endOffset-row.startOffset)throw new HubError('Phần video không khớp vị trí tải hiện tại.',409,'upload_failed');
  if(offset===0)videoSignature(new Uint8Array(bytes));
  if(!await repo.claim(row.id,'uploading','transferring',row.startOffset))throw new HubError('Phần video đang được xử lý ở màn khác.',409,'upload_failed');
  try{
    const body=form({upload_phase:'transfer',upload_session_id:row.session,start_offset:row.startOffset});body.set('video_file_chunk',new Blob([bytes],{type:row.payload.type}),row.payload.name);
    const result=await write(context.version,`${context.pageId}/videos`,context.token,body),offsets=videoOffsets(result,row.fileSize,row.startOffset);
    if(offsets.startOffset>row.endOffset)throw new HubError('Meta xác nhận vượt phần video đã tải.',502,'upload_failed');
    await repo.update(row.id,{...offsets,state:'uploading'});return videoProjection(await repo.get(row.id));
  }catch(error){await repo.update(row.id,{state:'failed'});try{await repo.actions.finish({id:row.id,kind:'video'},'failed',null);}catch{/* The failed job still blocks publication. */}if(error instanceof HubError&&['permission','token','provider'].includes(error.kind))throw error;throw new HubError('Tải video chưa hoàn tất; chưa gửi lệnh xuất bản. Tạo lượt tải mới để thử lại.',502,'upload_failed');}
}
export async function finishVideo(context,row,repo,write=metaVideoWrite) {
  if(['submitted','ready','scheduled'].includes(row.state))return {...videoProjection(row),repeated:true};
  if(['finishing','unknown'].includes(row.state))throw new HubError('Chưa xác nhận kết quả xuất bản video. Kiểm tra Facebook trước khi tạo lượt mới.',409,'delivery_unknown');
  if(row.state!=='uploading'||row.startOffset!==row.fileSize||row.endOffset!==row.fileSize||Date.now()>row.expires)throw new HubError('Video chưa tải đủ hoặc phiên đã hết hạn.',409,'upload_failed');
  const at=scheduledTime(row.payload.scheduledAt);
  if(!await repo.claim(row.id,'uploading','finishing',row.startOffset))throw new HubError('Lệnh xuất bản video đã được nhận. Kiểm tra trước khi thử lại.',409,'delivery_unknown');
  const identity={id:row.id,userId:context.userId,pageId:context.pageId,kind:'video'};
  try{
    const body=form({upload_phase:'finish',upload_session_id:row.session,published:!at,title:row.payload.title,description:row.payload.text});if(at)body.set('scheduled_publish_time',String(at));
    const result=await write(context.version,`${context.pageId}/videos`,context.token,body);
    if(result.success!==true)throw new HubError('Meta chưa xác nhận tiếp nhận video.',503,'delivery_unknown');
    await repo.update(row.id,{state:at?'scheduled':'submitted'});const projection=videoProjection(await repo.get(row.id));await repo.actions.finish(identity,'succeeded',projection);return projection;
  }catch(error){const unknown=!(error instanceof HubError)||error.kind==='delivery_unknown';try{await repo.update(row.id,{state:unknown?'unknown':'failed'});await repo.actions.finish(identity,unknown?'unknown':'failed',null);}catch{/* A finishing row also prevents duplicate publication. */}if(unknown)throw new HubError('Chưa xác nhận kết quả xuất bản video. Kiểm tra Facebook trước khi tạo lượt mới.',503,'delivery_unknown');throw error;}
}
