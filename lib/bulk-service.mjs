import {HubError} from './meta.mjs';
import {runOutbound} from './outbound-service.mjs';
import {startVideo,transferVideo,finishVideo} from './video-service.mjs';
import {targetView} from './bulk-policy.mjs';

export async function runBulkTarget(batch,target,context,repo,deps){
  if(target.status==='succeeded')return targetView(target);
  const previous=await deps.actions.find(target.action_id);
  if(previous?.status==='succeeded'){
    const result=JSON.parse(previous.result);await repo.finishTarget(target.id,'succeeded',result);return {...targetView(target),state:'succeeded',result};
  }
  if(['failed','unknown'].includes(target.status))return targetView(target);
  if(target.status==='processing'){
    if(target.lease_expires>Date.now())throw new HubError('Page này đang được xử lý ở màn khác. Làm mới kết quả sau ít phút.',409,'busy');
    await repo.finishTarget(target.id,'unknown',null,'Lượt gửi bị gián đoạn, cần kiểm tra trên Facebook trước khi đăng lại.');
    return {...targetView(target),state:'unknown',error:'Cần kiểm tra kết quả trên Facebook.'};
  }
  if(batch.status!=='ready'||batch.expires<Date.now())throw new HubError('Đợt đăng chưa tải đủ tệp hoặc tệp tạm đã hết hạn 7 ngày.',409);
  if(!await repo.claimTarget(target.id,target.status))throw new HubError('Page đang được xử lý ở màn khác.',409,'busy');
  try{
    let result,state='succeeded';
    if(batch.payload.kind==='photos'){
      const photos=await deps.photos(batch.media);
      result=await (deps.publish||runOutbound)(context,{action:'publish',requestId:target.action_id,text:batch.payload.text,photos,scheduledAt:batch.payload.scheduledAt},deps.actions);
    }else{
      let video=await deps.videos.get(target.action_id);
      if(!video){const f=batch.payload.files[0];result=await (deps.start||startVideo)(context,{requestId:target.action_id,name:f.name,size:f.size,type:f.type,fingerprint:f.hash,text:batch.payload.text,title:batch.payload.title,scheduledAt:batch.payload.scheduledAt},deps.videos);}
      else if(video.state==='uploading'&&video.startOffset<video.fileSize){
        const bytes=await deps.range(batch.media[0],video.startOffset,video.endOffset-video.startOffset);
        result=await (deps.transfer||transferVideo)(context,video,video.startOffset,bytes,deps.videos);
      }else{result=await (deps.finish||finishVideo)(context,video,deps.videos);}
      state=['submitted','ready','scheduled'].includes(result.state)?'succeeded':'uploading';
      if(['failed','unknown','finishing','transferring','starting'].includes(result.state))throw new HubError('Lượt video trước chưa xác nhận kết quả. Kiểm tra Facebook trước khi tạo lượt mới.',409,'delivery_unknown');
    }
    await repo.finishTarget(target.id,state,result);
    return {...targetView(target),state,result,error:null};
  }catch(error){
    const unknown=!(error instanceof HubError)||error.kind==='delivery_unknown';
    const message=error instanceof HubError?error.message:'Chưa xác nhận kết quả. Kiểm tra Facebook trước khi đăng lại.';
    try{await repo.finishTarget(target.id,unknown?'unknown':'failed',null,message);}catch{/* The processing lease prevents a duplicate after an outage. */}
    return {...targetView(target),state:unknown?'unknown':'failed',result:null,error:message};
  }
}
