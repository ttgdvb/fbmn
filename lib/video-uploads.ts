import { database,secretKey,signedIn } from './core';
import { authorizedPage,limitedBody,pageToolsError } from './page-tools';
import { videoRepository } from './video-repository.mjs';
import { HubError,metaRequest } from './meta.mjs';
import { auditStatement } from './accounts';
import { startVideo,transferVideo,finishVideo } from './video-service.mjs';
import { MAX_VIDEO_CHUNK,uploadId,videoProjection } from './video-policy.mjs';

type Row=Record<string,any>;
const json=(data:unknown)=>Response.json(data,{headers:{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
export async function getVideoUploads(r:Request){
  const user=await signedIn(r),params=new URL(r.url).searchParams,id=params.get('id'),context=await authorizedPage(user,params.get('pageId'),'publish',!!id),repo=videoRepository(database(),secretKey(),user,context.pageId,auditStatement);
  if(!id)return json({uploads:(await repo.list()).map(videoProjection)});
  const row=await repo.get(uploadId(id));if(!row)throw new HubError('Không có lượt tải video này trên tài khoản và Page đang chọn.',404);
  if(row.videoId&&['submitted','ready','scheduled'].includes(row.state)){
    const info=await metaRequest(context.version,`${row.videoId}?fields=id,status`,context.token),status=info.status?.video_status;
    if(status==='error'){await repo.update(row.id,{state:'failed'});row.state='failed';}
    else if(status==='ready'&&row.state==='submitted'){await repo.update(row.id,{state:'ready'});row.state='ready';}
  }
  return json(videoProjection(row));
}
export async function postVideoUploads(r:Request){
  const user=await signedIn(r);if(r.headers.get('origin')!==new URL(r.url).origin)throw new HubError('Yêu cầu không hợp lệ.',403);
  const params=new URL(r.url).searchParams;
  if(r.headers.get('content-type')?.startsWith('application/octet-stream')){
    const context=await authorizedPage(user,params.get('pageId'),'publish'),repo=videoRepository(database(),secretKey(),user,context.pageId,auditStatement),row=await repo.get(uploadId(params.get('id')));
    if(!row)throw new HubError('Không có lượt tải video này trên tài khoản và Page đang chọn.',404);
    const offset=Number(r.headers.get('x-video-offset'));if(!r.headers.has('x-video-offset')||!Number.isSafeInteger(offset)||offset!==row.startOffset||row.state!=='uploading')throw new HubError('Vị trí tải video chưa hợp lệ.',409,'upload_failed');
    const expected=row.endOffset-row.startOffset;if(expected<=0||expected>MAX_VIDEO_CHUNK)throw new HubError('Không có phần video phù hợp để tải.',409,'upload_failed');
    const bytes=await limitedBody(r,expected);
    return json(await transferVideo(context,row,offset,bytes,repo));
  }
  let input:Row;try{input=JSON.parse(new TextDecoder().decode(await limitedBody(r,100000)));}catch(e){if(e instanceof HubError)throw e;throw new HubError('Nội dung yêu cầu chưa hợp lệ.');}
  if(!input||!['start','finish'].includes(input.action))throw new HubError('Tác vụ video chưa hợp lệ.');
  const context=await authorizedPage(user,input.pageId,'publish'),repo=videoRepository(database(),secretKey(),user,context.pageId,auditStatement);
  if(input.action==='start')return json(await startVideo(context,input,repo));
  const row=await repo.get(uploadId(input.id));if(!row)throw new HubError('Không có lượt tải video này trên tài khoản và Page đang chọn.',404);
  return json(await finishVideo(context,row,repo));
}
export {pageToolsError as videoError};
