'use client';
import {useState,type FormEvent} from 'react';
import {Pencil,RotateCcw,Trash2} from 'lucide-react';
import {Dialog} from './hub-ui';
import type {Act,UserRecord} from './hub-types';

export type AccountDetailsMode='edit'|'delete'|'restore';
export function AccountDetailsDialog({mode,user,users,act,busy,onClose,onDone}:{mode:AccountDetailsMode;user:UserRecord;users:UserRecord[];act:Act;busy:boolean;onClose:()=>void;onDone:()=>void}){
  const [name,setName]=useState(user.name),[username,setUsername]=useState(user.username),[error,setError]=useState('');
  const normalized=username.trim().toLowerCase();
  const duplicate=users.some(u=>u.id!==user.id&&u.username.toLowerCase()===normalized);
  const valid=/^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(normalized);
  const renamed=normalized!==user.username;
  const dirty=name.trim()!==user.name||renamed;
  const title=mode==='edit'?'Sửa thông tin tài khoản':mode==='delete'?'Xóa tài khoản nhân sự?':'Khôi phục tài khoản?';
  async function submit(e:FormEvent){
    e.preventDefault();setError('');
    if(mode==='edit'&&(!valid||duplicate||!name.trim())){setError(duplicate?'Tên đăng nhập đã được dùng, kể cả tài khoản trong mục Đã xóa.':'Nhập đầy đủ họ tên và tên đăng nhập hợp lệ.');return;}
    try{
      if(mode==='edit')await act({action:'updateUser',userId:user.id,name:name.trim(),username:normalized,originalName:user.name,originalUsername:user.username},renamed?'Đã cập nhật. Nhân viên cần đăng nhập lại bằng tên mới.':'Đã cập nhật thông tin tài khoản.');
      else await act({action:mode==='delete'?'deleteUser':'restoreUser',userId:user.id},mode==='delete'?'Đã xóa mềm tài khoản, kết thúc phiên và thu hồi quyền Page.':'Đã khôi phục tài khoản ở trạng thái khóa, chưa giao Page.');
      onDone();
    }catch(e){setError(e instanceof Error?e.message:'Chưa cập nhật được tài khoản.');}
  }
  return <Dialog title={title} onClose={()=>{if(!busy)onClose();}}><form className="dialog-body" onSubmit={submit}>
    {mode==='edit'?<>
      <label>Họ và tên<input name="name" value={name} onChange={e=>setName(e.target.value)} required maxLength={80} disabled={busy}/></label>
      <label>Tên đăng nhập<input name="username" value={username} onChange={e=>setUsername(e.target.value.toLowerCase())} onBlur={()=>setUsername(normalized)} required minLength={3} maxLength={64} pattern={'[a-z0-9][a-z0-9_.@\\-]{2,63}'} autoComplete="off" disabled={busy} aria-invalid={!valid||duplicate}/><small className={duplicate?'field-error':''}>{duplicate?'Tên đăng nhập này đã được dùng.':'Từ 3–64 ký tự: chữ không dấu, số, dấu . _ @ -'}</small></label>
      <p>{renamed?'Đổi tên đăng nhập sẽ kết thúc mọi phiên của nhân viên. Hãy bàn giao tên mới; mật khẩu hiện tại vẫn dùng được.':'Cập nhật họ tên không kết thúc phiên đăng nhập. Quyền Page được quản lý ở phần phân quyền.'}</p>
    </>:<>
      <b>{user.name} · {user.username}</b>
      {mode==='delete'?<><p>Tài khoản sẽ chuyển vào mục Đã xóa, không thể đăng nhập. Mọi phiên và quyền Page của tài khoản sẽ được thu hồi.</p><p>Bài đã đăng, lịch đăng đã giao cho Facebook và lịch sử thao tác được giữ lại. Có thể khôi phục tài khoản sau.</p></>:<><p>Tài khoản sẽ trở lại danh sách sử dụng ở trạng thái khóa và chưa có quyền Page.</p><p>Anh cần kiểm tra thông tin, giao lại Page và mở khóa khi muốn nhân viên sử dụng. Tên đăng nhập được giữ nguyên; nhân viên phải đổi mật khẩu ở lần đăng nhập tiếp theo.</p></>}
    </>}
    {error&&<div className="notice error" role="alert">{error}</div>}
    <div className="dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>Hủy</button><button className={mode==='delete'?'danger':'primary'} disabled={busy||(mode==='edit'&&(!dirty||!name.trim()||!valid||duplicate))}>{mode==='edit'?<Pencil size={15}/>:mode==='delete'?<Trash2 size={15}/>:<RotateCcw size={15}/>} {mode==='edit'?'Lưu thông tin':mode==='delete'?'Xóa tài khoản':'Khôi phục và giữ khóa'}</button></div>
  </form></Dialog>;
}
