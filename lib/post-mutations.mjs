import {HubError,metaRequest} from './meta.mjs';
import {digest} from './security.mjs';
import {metaWrite,metaDelete} from './social-api.mjs';

export function pagePostId(value){if(typeof value!=='string'||!/^\d+_\d+$/.test(value)||value.length>150)throw new HubError('Mã bài viết trên Page chưa hợp lệ.');return value;}
export async function runPostMutation(context,input,repository,{read=metaRequest,write=metaWrite,remove=metaDelete}={}){
  if(!['edit-post','delete-post'].includes(input.action)||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId||''))throw new HubError('Tác vụ hoặc mã yêu cầu chưa hợp lệ.');
  const postId=pagePostId(input.postId),text=typeof input.text==='string'?input.text.trim():'';
  if(input.action==='edit-post'&&(typeof input.text!=='string'||text.length>20000||typeof input.originalText!=='string'||input.originalText.length>20000))throw new HubError('Nội dung bài viết tối đa 20.000 ký tự; tải lại bài trước khi sửa.');
  const identity={id:input.requestId,userId:context.userId,pageId:context.pageId,kind:input.action,hash:await digest(JSON.stringify({action:input.action,postId,text:input.action==='edit-post'?text:null,originalText:input.action==='edit-post'?input.originalText:null}))};
  function previous(row){
    if(!row||row.userId!==identity.userId||row.pageId!==identity.pageId||row.kind!==identity.kind||row.hash!==identity.hash)throw new HubError('Mã thao tác đã được dùng cho nội dung khác.',409);
    if(row.status==='succeeded')return{...JSON.parse(row.result),repeated:true};
    throw new HubError(row.status==='failed'?'Tác vụ trước bị từ chối. Kiểm tra lỗi trước khi tạo thao tác mới.':'Chưa xác nhận kết quả. Kiểm tra bài trên Facebook trước khi thử thao tác mới.',409,row.status==='failed'?'rejected':'delivery_unknown');
  }
  const existing=await repository.find(identity.id);if(existing)return previous(existing);
  const current=await read(context.version,`${postId}?fields=id,message,from{id}`,context.token);
  if(current.id!==postId||current.from?.id!==context.pageId)throw new HubError('Bài viết không thuộc Page đang được giao quyền.',403);
  if(input.action==='edit-post'&&String(current.message||'')!==input.originalText)throw new HubError('Nội dung bài đã thay đổi. Đóng biểu mẫu, làm mới danh sách rồi sửa lại.',409,'stale');
  if(!await repository.reserve(identity))return previous(await repository.find(identity.id));
  try{
    const response=input.action==='edit-post'?await write(context.version,postId,context.token,{message:text}):await remove(context.version,postId,context.token);
    if(response.success!==true)throw new HubError('Meta chưa xác nhận thay đổi. Kiểm tra bài trên Facebook trước khi thử lại.',503,'delivery_unknown');
    const result={ok:true,postId,action:input.action,url:`https://www.facebook.com/${postId}`};await repository.finish(identity,'succeeded',result);return result;
  }catch(error){
    const unknown=!(error instanceof HubError)||error.kind==='delivery_unknown';
    try{await repository.finish(identity,unknown?'unknown':'failed',null);}catch{/* A reserved action prevents duplicate delivery after storage failure. */}
    if(unknown)throw new HubError('Chưa xác nhận kết quả thay đổi bài. Kiểm tra trực tiếp trên Facebook trước khi thao tác mới.',503,'delivery_unknown');
    if(error.kind==='permission'||error.kind==='provider')throw new HubError('Meta không cho phép sửa/xóa bài này. Có thể do loại bài, quyền hoặc bài được tạo bởi ứng dụng khác. Mở Facebook để xử lý.',error.status,error.kind);
    throw error;
  }
}
