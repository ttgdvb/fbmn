'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { UserPlus, ShieldCheck, KeyRound, LockKeyhole, Unlock, Search, Check, UsersRound, Pencil, Trash2, RotateCcw } from 'lucide-react';
import { Dialog } from './hub-ui';
import { PagePermissionEditor, emptyGrant } from './page-permission-editor';
import { CreateAccountDialog, AccountCreatedDialog, type CreatedAccess } from './create-account-dialog';
import { AccountDetailsDialog, type AccountDetailsMode } from './account-details-dialog';
import type { Act, UserRecord, Grant, PageRecord, AuditEntry, PageGrantDraft } from './hub-types';

const date = (v: string | null | undefined) => v ? new Date(v).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : 'Chưa ghi nhận';
export function TeamPanel({ users, grants, pages, audit, act, busy }: { users: UserRecord[]; grants: Grant[]; pages: PageRecord[]; audit: AuditEntry[]; act: Act; busy: boolean }) {
  const [selectedId, setSelectedId] = useState(users.find(u => !u.owner&&!u.deleted_at)?.id || users[0]?.id || '');
  const [search, setSearch] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [draft, setDraft] = useState<Record<string, PageGrantDraft>>({});
  const [dialog, setDialog] = useState<{ type: 'create' } | { type: 'reset' | 'status' | AccountDetailsMode; user: UserRecord } | null>(null);
  const [error, setError] = useState('');
  const [createdAccess, setCreatedAccess] = useState<CreatedAccess | null>(null);
  const visibleUsers = users.filter(u => !!u.deleted_at===showDeleted && `${u.name} ${u.username}`.toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi')));
  const selected = visibleUsers.find(u => u.id === selectedId)||visibleUsers[0], chosenId=selected?.id;
  useEffect(() => { let active = true; queueMicrotask(() => { if (active) setDraft(Object.fromEntries(grants.filter(g => g.user_id === chosenId).map(g => [g.page_id, { role: g.role, canPublish: !!g.can_publish, canMessage: !!g.can_message }]))); }); return () => { active = false; }; }, [grants, chosenId]);
  const staff = users.filter(u => !u.owner&&!u.deleted_at), active = staff.filter(u => u.active), deleted=users.filter(u=>!u.owner&&u.deleted_at);
  const saved = Object.fromEntries(grants.filter(g => g.user_id === chosenId).map(g => [g.page_id, { role: g.role, canPublish: !!g.can_publish, canMessage: !!g.can_message }]));
  const dirty = pages.some(p => { const a = draft[p.id] || emptyGrant, b = saved[p.id] || emptyGrant; return a.role !== b.role || a.canPublish !== b.canPublish || a.canMessage !== b.canMessage; });
  const count = Object.values(draft).filter(g => g.role !== 'none').length;

  async function submitAccount(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    const f = new FormData(e.currentTarget);
    try {
      if (dialog?.type !== 'reset') return;
      await act({ action: 'resetUserPassword', userId: dialog.user.id, password: f.get('password') }, 'Đã đặt mật khẩu tạm. Nhân viên cần đổi khi đăng nhập.');
      setDialog(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Chưa lưu được tài khoản.'); }
  }
  function open(next: typeof dialog) { setError(''); setDialog(next); }
  return <>
    <section className="metrics"><div><span className="metric-icon blue"><UsersRound size={20} /></span><div><span>Tài khoản nhân viên</span><b>{staff.length}</b></div></div><div><span className="metric-icon green"><ShieldCheck size={20} /></span><div><span>Đang hoạt động</span><b>{active.length}</b></div></div><div><span className="metric-icon sand"><LockKeyhole size={20} /></span><div><span>Đã khóa</span><b>{staff.length - active.length}</b></div></div></section>
    <div className="team-layout"><section className="panel team-list"><div className="panel-head"><div><h2>Tài khoản nội bộ</h2><p>Admin tạo tài khoản và quyết định Page được truy cập.</p></div><button className="primary compact" disabled={busy} onClick={() => open({ type: 'create' })}><UserPlus size={16} />Tạo tài khoản</button></div>
      <div className="account-tabs"><button type="button" className={!showDeleted?'current':''} aria-pressed={!showDeleted} disabled={busy} onClick={()=>setShowDeleted(false)}>Đang sử dụng ({staff.length})</button><button type="button" className={showDeleted?'current':''} aria-pressed={showDeleted} disabled={busy} onClick={()=>setShowDeleted(true)}>Đã xóa ({deleted.length})</button></div>
      <label className="search team-search"><Search size={16} /><input aria-label="Tìm tài khoản" placeholder="Tìm tên hoặc tên đăng nhập" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <div className="team-members">{visibleUsers.map(u => <button key={u.id} disabled={busy} onClick={() => { setSelectedId(u.id); }} className={`team-member ${selected?.id === u.id ? 'selected-member' : ''}`}><span className="avatar user-avatar">{u.name[0].toUpperCase()}</span><span className="member-info"><strong>{u.name}</strong><small>{u.username}</small><span className={`badge ${!u.deleted_at&&(u.owner || u.active) ? 'good' : 'warning'}`}>{u.deleted_at?'Đã xóa':u.owner ? 'Admin · Toàn quyền' : u.active ? 'Đang hoạt động' : 'Đã khóa'}</span></span><span className="member-count">{u.owner ? pages.length : grants.filter(g => g.user_id === u.id).length}<small>Page</small></span></button>)}</div>
      {!visibleUsers.length && <div className="team-intro"><UsersRound size={24} /><p>{showDeleted?'Chưa có tài khoản đã xóa phù hợp.':'Không có tài khoản phù hợp với từ khóa tìm kiếm.'}</p></div>}
    </section><section className="panel permissions-panel">{selected ? <><div className="panel-head"><div><span className="eyebrow">PHÂN QUYỀN THEO PAGE</span><h2>{selected.name}</h2><p>{selected.username} · {selected.deleted_at?'Tài khoản đã xóa':selected.owner ? 'Admin' : selected.active ? 'Nhân viên' : 'Tài khoản đang khóa'}</p><small className="muted">Lần đăng nhập: {date(selected.last_login)}</small></div><ShieldCheck size={26} /></div>
      {selected.deleted_at ? <div className="archived-account"><Trash2 size={30}/><h3>Tài khoản đã xóa</h3><p>Đã xóa lúc {date(selected.deleted_at)}. Tài khoản không thể đăng nhập và không còn quyền Page. Lịch sử thao tác vẫn được giữ lại.</p><button className="secondary compact" disabled={busy} onClick={()=>open({type:'restore',user:selected})}><RotateCcw size={15}/>Khôi phục tài khoản</button></div> : selected.owner ? <div className="permission-owner"><ShieldCheck size={38} /><h3>Admin có quyền trên toàn bộ Page</h3><p>Anh quản lý kết nối Facebook, tài khoản nội bộ và việc giao quyền. Tài khoản admin không thể bị sửa, khóa hoặc xóa ở đây.</p></div> : <>
        <div className="member-actions"><button className="secondary compact" disabled={busy} onClick={()=>open({type:'edit',user:selected})}><Pencil size={15}/>Sửa thông tin</button><button className="secondary compact" disabled={busy} onClick={() => open({ type: 'reset', user: selected })}><KeyRound size={15} />Đặt lại mật khẩu</button><button className="secondary compact" disabled={busy} onClick={() => open({ type: 'status', user: selected })}>{selected.active ? <LockKeyhole size={15} /> : <Unlock size={15} />}{selected.active ? 'Khóa tài khoản' : 'Mở khóa'}</button><button className="secondary compact account-delete" disabled={busy} onClick={()=>open({type:'delete',user:selected})}><Trash2 size={15}/>Xóa tài khoản</button></div>
        {selected.must_change_password ? <div className="inline-note">Tài khoản cần đổi mật khẩu tạm ở lần đăng nhập tiếp theo.</div> : null}
        <div className="member-grants"><PagePermissionEditor key={selected.id} pages={pages} draft={draft} setDraft={setDraft} busy={busy} /></div>
        <div className="selection-footer"><small>{count} Page được giao{dirty ? ' · Có thay đổi chưa lưu' : ''}</small><button className="primary compact" disabled={!dirty || busy} onClick={() => { void act({ action: 'savePermissions', userId: selected.id, grants: Object.entries(draft).filter(([, grant]) => grant.role !== 'none').map(([pageId, grant]) => ({ pageId, ...grant })) }, 'Đã cập nhật quyền Page.').catch(() => {}); }}><Check size={16} />Lưu phân quyền</button></div>
      </>}
    </> : <div className="empty-state"><h3>Chọn một tài khoản</h3><p>Xem và điều chỉnh quyền Page của nhân viên.</p></div>}</section></div>
    <section className="panel audit-panel"><div className="panel-head"><div><h2>Hoạt động gần đây</h2><p>Các thay đổi tài khoản và phân quyền được ghi lại.</p></div></div>{audit.length ? <div className="audit-list">{audit.map(a => <div key={a.id}><span><b>{a.action}</b><small>{a.actor_name} · {a.subject}</small></span><time>{date(a.created)}</time></div>)}</div> : <p className="inline-note">Chưa có thay đổi tài khoản hoặc phân quyền.</p>}</section>
    {dialog?.type === 'create' && <CreateAccountDialog users={users} pages={pages} act={act} busy={busy} onClose={() => setDialog(null)} onCreated={(id, access) => { setShowDeleted(false); setSelectedId(id); setSearch(''); setDialog(null); setCreatedAccess(access); }} />}
    {createdAccess && <AccountCreatedDialog access={createdAccess} onClose={() => setCreatedAccess(null)} />}
    {dialog&&dialog.type!=='create'&&['edit','delete','restore'].includes(dialog.type)&&<AccountDetailsDialog key={dialog.user.id} mode={dialog.type as AccountDetailsMode} user={dialog.user} users={users} act={act} busy={busy} onClose={()=>setDialog(null)} onDone={()=>{if(dialog.type==='delete'){setSelectedId('');setSearch('');}if(dialog.type==='restore'){setShowDeleted(false);setSearch('');setSelectedId(dialog.user.id);}setDialog(null);}}/>}
    {dialog && (dialog.type === 'reset'||dialog.type==='status') && <Dialog title={dialog.type === 'reset' ? 'Đặt lại mật khẩu tạm' : dialog.user.active ? 'Khóa tài khoản nhân viên?' : 'Mở khóa tài khoản?'} onClose={() => { if (!busy) setDialog(null); }}>
      {dialog.type === 'reset' ? <form className="dialog-body" onSubmit={submitAccount}><p>Đặt mật khẩu tạm mới cho <b>{dialog.user.name}</b>. Những phiên đăng nhập hiện tại sẽ kết thúc.</p>
        <label>Mật khẩu tạm<input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} placeholder="Từ 12 ký tự" /><small>Chuyển mật khẩu cho nhân viên qua kênh riêng. Nhân viên phải đổi mật khẩu khi đăng nhập.</small></label>{error && <div className="notice error" role="alert">{error}</div>}<div className="dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className="primary" disabled={busy}>Đặt mật khẩu tạm</button></div></form>
      : <div className="dialog-body"><p>{dialog.user.active ? 'Khóa tài khoản sẽ kết thúc ngay các phiên đăng nhập. Quyền Page được giữ để có thể mở lại sau.' : 'Tài khoản sẽ được đăng nhập lại và dùng các quyền Page đã giao.'}</p><b>{dialog.user.name} · {dialog.user.username}</b>{error && <div className="notice error" role="alert">{error}</div>}<div className="dialog-actions"><button className="secondary" disabled={busy} onClick={() => setDialog(null)}>Hủy</button><button className={dialog.user.active ? 'danger' : 'primary'} disabled={busy} onClick={() => { void act({ action: 'setUserActive', userId: dialog.user.id, active: !dialog.user.active }, dialog.user.active ? 'Đã khóa tài khoản và kết thúc các phiên.' : 'Đã mở khóa tài khoản.').then(() => setDialog(null)).catch(e => setError(e.message)); }}>{dialog.user.active ? 'Khóa tài khoản' : 'Mở khóa'}</button></div></div>}
    </Dialog>}
  </>;
}
