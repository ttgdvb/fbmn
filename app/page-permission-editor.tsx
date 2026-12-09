'use client';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { Search } from 'lucide-react';
import type { PageRecord, PageGrantDraft } from './hub-types';

export const emptyGrant: PageGrantDraft = { role: 'none', canPublish: false, canMessage: false };
export function PagePermissionEditor({ pages, draft, setDraft, busy, prefix = 'Quyền của' }: { pages: PageRecord[]; draft: Record<string, PageGrantDraft>; setDraft: Dispatch<SetStateAction<Record<string, PageGrantDraft>>>; busy: boolean; prefix?: string }) {
  const [search, setSearch] = useState('');
  const filtered = pages.filter(p => `${p.name} ${p.id} ${p.branch}`.toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi')));
  const count = Object.values(draft).filter(g => g.role !== 'none').length;
  function change(id: string, patch: Partial<PageGrantDraft>) { setDraft(old => ({ ...old, [id]: { ...(old[id] || emptyGrant), ...patch } })); }
  return <>
    <div className="permission-guide"><p><b>Xem Page:</b> xem tên, mã, cơ sở và trạng thái. <b>Quản lý thông tin:</b> thêm quyền cập nhật cơ sở.</p><p><b>Đăng bài:</b> đăng chữ/ảnh dưới tên Page. <b>Messenger:</b> xem hội thoại và trả lời khách hàng.</p><small>Hai quyền tác vụ được bật riêng. Kết nối Facebook phải được Meta cấp đủ quyền; nhân viên không quản lý tài khoản hoặc kết nối.</small></div>
    <label className="search"><Search size={16} /><input aria-label="Tìm Page để phân quyền" value={search} onChange={e => setSearch(e.target.value)} placeholder="Tìm tên Page hoặc cơ sở" disabled={busy} /></label>
    <div className="permission-bulk"><button type="button" className="text-button" disabled={busy || !pages.length} onClick={() => setDraft(old => Object.fromEntries(pages.map(p => [p.id, old[p.id]?.role && old[p.id].role !== 'none' ? old[p.id] : { ...emptyGrant, role: 'viewer' }])))}>Cho xem tất cả</button><button type="button" className="text-button muted" disabled={busy || !count} onClick={() => setDraft({})}>Thu hồi tất cả</button><small>{count}/{pages.length} Page được giao</small></div>
    <div className="grant-editor-list">{filtered.map(p => {
      const grant = draft[p.id] || emptyGrant, assigned = grant.role !== 'none';
      return <div className="grant-editor-row" key={p.id}><div className="grant-editor-title"><span><b>{p.name}</b><small>{p.branch || 'Chưa gắn cơ sở'} · {p.id}</small></span><select aria-label={`${prefix} ${p.name}`} value={grant.role} disabled={busy} onChange={e => change(p.id, e.target.value === 'none' ? emptyGrant : { role: e.target.value as PageGrantDraft['role'] })}><option value="none">Không được giao</option><option value="viewer">Xem Page</option><option value="manager">Quản lý thông tin</option></select></div><div className="grant-task-options"><label><input type="checkbox" aria-label={`Đăng bài trên ${p.name}`} checked={assigned && grant.canPublish} disabled={busy || !assigned} onChange={e => change(p.id, { canPublish: e.target.checked })} />Đăng bài</label><label><input type="checkbox" aria-label={`Messenger của ${p.name}`} checked={assigned && grant.canMessage} disabled={busy || !assigned} onChange={e => change(p.id, { canMessage: e.target.checked })} />Messenger</label>{!assigned && <small>Chọn quyền thông tin Page trước.</small>}</div></div>;
    })}{!filtered.length && <p className="inline-note">{pages.length ? 'Không có Page phù hợp từ khóa.' : 'Chưa có Page. Có thể tạo nhân viên trước và giao Page sau.'}</p>}</div>
  </>;
}
