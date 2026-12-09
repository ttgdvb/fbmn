'use client';
import { useState, type FormEvent } from 'react';
import { Check, Copy, Eye, EyeOff, RefreshCw, ShieldCheck, UserPlus } from 'lucide-react';
import { Dialog } from './hub-ui';
import { PagePermissionEditor } from './page-permission-editor';
import type { Act, PageRecord, UserRecord, PageGrantDraft } from './hub-types';
import { generateTemporaryPassword, suggestUsername } from '../lib/account-setup.mjs';

export type CreatedAccess = { name: string; username: string; password: string; pageCount: number; refreshPending: boolean };

export function CreateAccountDialog({ users, pages, act, busy, onClose, onCreated }: { users: UserRecord[]; pages: PageRecord[]; act: Act; busy: boolean; onClose: () => void; onCreated: (userId: string, access: CreatedAccess) => void }) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [manualUsername, setManualUsername] = useState(false);
  const [password, setPassword] = useState(generateTemporaryPassword);
  const [showPassword, setShowPassword] = useState(false);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState<Record<string, PageGrantDraft>>({});
  const [error, setError] = useState('');
  const normalized = username.trim().toLowerCase();
  const duplicate = users.some(u => u.username.toLowerCase() === normalized);
  const validUsername = /^[a-z0-9][a-z0-9_.@-]{2,63}$/.test(normalized);
  const grants = Object.entries(draft).filter(([, grant]) => grant.role !== 'none').map(([pageId, grant]) => ({ pageId, ...grant }));

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    if (duplicate || !validUsername) { setError(duplicate ? 'Tên đăng nhập đã tồn tại. Hãy chọn tên khác.' : 'Tên đăng nhập chưa hợp lệ.'); return; }
    try {
      const result = await act({ action: 'createUser', name: name.trim(), username: normalized, password, grants });
      if (!result.userId) throw new Error('Chưa nhận được xác nhận tạo tài khoản. Vui lòng tải lại danh sách trước khi thử lại.');
      onCreated(result.userId, { name: name.trim(), username: result.username || normalized, password, pageCount: result.assignedPageCount ?? grants.length, refreshPending: !!result.refreshPending });
      setPassword('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Chưa tạo được tài khoản.'); }
  }
  async function copyPassword() {
    try { await navigator.clipboard.writeText(password); setCopied(true); }
    catch { setError('Chưa sao chép được. Bấm Hiển thị để chọn và sao chép mật khẩu trực tiếp.'); }
  }
  return <Dialog wide title="Khởi tạo tài khoản nhân sự" onClose={() => { if (!busy) onClose(); }}><form className="onboarding-form" onSubmit={submit}>
    <div className="onboarding-content"><section className="onboarding-section"><div className="section-number">1</div><div className="onboarding-section-body"><h3>Thông tin nhân sự</h3><p>Nhân viên dùng tài khoản này để vào những Page được anh giao.</p><div className="form-columns">
      <label>Họ và tên<input name="name" value={name} onChange={e => { setName(e.target.value); if (!manualUsername) setUsername(suggestUsername(e.target.value)); }} required maxLength={80} autoComplete="off" placeholder="Ví dụ: Nguyễn Văn An" disabled={busy} /></label>
      <label>Tên đăng nhập<input name="username" value={username} onChange={e => { setUsername(e.target.value.toLowerCase()); setManualUsername(true); }} onBlur={() => setUsername(v => v.trim())} required minLength={3} maxLength={64} pattern={'[a-z0-9][a-z0-9_.@\\-]{2,63}'} autoComplete="off" disabled={busy} aria-invalid={normalized.length > 0 && (!validUsername || duplicate)} /><small className={duplicate ? 'field-error' : ''}>{duplicate ? 'Tên này đã được dùng. Chọn một tên khác.' : 'Từ 3–64 ký tự: chữ không dấu, số, dấu . _ @ -'}</small><button type="button" className="text-button" disabled={busy || !name.trim()} onClick={() => { setManualUsername(false); setUsername(suggestUsername(name)); }}>Đề xuất từ họ tên</button></label>
    </div></div></section>
    <section className="onboarding-section"><div className="section-number">2</div><div className="onboarding-section-body"><h3>Giao Page và quyền truy cập</h3><p>Chọn ngay lúc tạo. Anh có thể điều chỉnh hoặc thu hồi về sau.</p><PagePermissionEditor pages={pages} draft={draft} setDraft={setDraft} busy={busy} prefix="Quyền khi tạo của" />
      {!grants.length && <p className="creation-hint">Chưa chọn Page: tài khoản vẫn được tạo nhưng chưa thấy Page nào cho đến khi được giao quyền.</p>}
    </div></section>
    <section className="onboarding-section"><div className="section-number">3</div><div className="onboarding-section-body"><h3>Mật khẩu tạm để bàn giao</h3><p>Đã tạo ngẫu nhiên. Nhân viên phải đổi mật khẩu ở lần đăng nhập đầu.</p><label>Mật khẩu tạm<div className="password-entry"><input name="password" type={showPassword ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setCopied(false); }} required minLength={12} maxLength={128} autoComplete="new-password" disabled={busy} /><button type="button" className="icon-button" aria-label={showPassword ? 'Ẩn mật khẩu tạm' : 'Hiển thị mật khẩu tạm'} disabled={busy} onClick={() => setShowPassword(v => !v)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div><small>Từ 12–128 ký tự. Hệ thống chỉ lưu bản băm mật khẩu.</small></label><div className="credential-buttons"><button type="button" className="secondary compact" disabled={busy} onClick={() => { setPassword(generateTemporaryPassword()); setCopied(false); }}><RefreshCw size={15} />Tạo mật khẩu khác</button><button type="button" className="secondary compact" disabled={busy || !password} onClick={() => void copyPassword()}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Đã sao chép' : 'Sao chép mật khẩu'}</button></div>
    </div></section>{error && <div className="notice error" role="alert">{error}</div>}</div>
    <div className="onboarding-footer"><span><ShieldCheck size={17} />Nhân viên · {grants.length} Page · Bắt buộc đổi mật khẩu</span><div><button type="button" className="secondary" disabled={busy} onClick={onClose}>Hủy</button><button className="primary" disabled={busy || !name.trim() || !validUsername || duplicate || password.length < 12 || password.length > 128}><UserPlus size={17} />{busy ? 'Đang khởi tạo…' : 'Tạo tài khoản & giao Page'}</button></div></div>
  </form></Dialog>;
}

export function AccountCreatedDialog({ access, onClose }: { access: CreatedAccess; onClose: () => void }) {
  const [showPassword, setShowPassword] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  async function copyAccess() {
    try {
      await navigator.clipboard.writeText(`Page Hub Việt Bắc\nĐịa chỉ: ${window.location.origin}\nNhân sự: ${access.name}\nTên đăng nhập: ${access.username}\nMật khẩu tạm: ${access.password}\nVui lòng đổi mật khẩu ở lần đăng nhập đầu.`);
      setCopied(true); setError('');
    } catch { setError('Chưa sao chép được. Có thể hiển thị và sao chép trực tiếp các thông tin bên dưới.'); }
  }
  return <Dialog title="Đã khởi tạo tài khoản" onClose={onClose}><div className="dialog-body created-account"><div className="created-heading"><span><Check size={24} /></span><div><h3>{access.name}</h3><p>Nhân viên · {access.pageCount} Page đã được giao</p></div></div>
    <p>Sao chép thông tin dưới đây để bàn giao qua kênh riêng. Nhân viên phải đổi mật khẩu tạm khi đăng nhập.</p>
    <label>Tên đăng nhập<input value={access.username} readOnly /></label><label>Mật khẩu tạm<div className="password-entry"><input value={access.password} readOnly type={showPassword ? 'text' : 'password'} /><button type="button" className="icon-button" aria-label={showPassword ? 'Ẩn mật khẩu đã tạo' : 'Hiển thị mật khẩu đã tạo'} onClick={() => setShowPassword(v => !v)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></label>
    <p className="small muted">Thông tin bàn giao chỉ hiển thị trong lần tạo này. Sau khi đóng, nếu cần mật khẩu khác, dùng Đặt lại mật khẩu.</p>
    {access.refreshPending && <div className="notice warning">Tài khoản đã được tạo nhưng danh sách chưa tải lại được. Sau khi lưu thông tin bàn giao, tải lại trang để xem tài khoản mới.</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    <button className="primary" onClick={() => void copyAccess()}>{copied ? <Check size={17} /> : <Copy size={17} />}{copied ? 'Đã sao chép thông tin đăng nhập' : 'Sao chép thông tin đăng nhập'}</button><div className="dialog-actions"><button className="secondary" onClick={onClose}>Đóng</button></div>
  </div></Dialog>;
}
