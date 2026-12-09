'use client';
import { useState, type FormEvent } from 'react';
import { KeyRound, Check } from 'lucide-react';
import type { Act } from './hub-types';

export function PasswordPanel({ act, busy, mandatory = false }: { act: Act; busy: boolean; mandatory?: boolean }) {
  const [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    const form = e.currentTarget, data = new FormData(form);
    if (data.get('newPassword') !== data.get('confirmPassword')) { setError('Hai lần nhập mật khẩu mới chưa khớp.'); return; }
    try {
      await act({ action: 'changePassword', currentPassword: data.get('currentPassword'), newPassword: data.get('newPassword') }, 'Đã đổi mật khẩu. Những phiên đăng nhập khác đã được kết thúc.');
      form.reset();
    } catch (e) { setError(e instanceof Error ? e.message : 'Chưa đổi được mật khẩu.'); }
  }
  return <section className="panel password-panel"><div className="panel-head"><div><span className="metric-icon green"><KeyRound size={20} /></span><h2>{mandatory ? 'Đổi mật khẩu tạm để bắt đầu' : 'Mật khẩu của anh/chị'}</h2><p>{mandatory ? 'Tạo mật khẩu riêng trước khi truy cập các Page được giao.' : 'Mật khẩu mới sẽ kết thúc các phiên khác của tài khoản này.'}</p></div></div><form className="settings-form" onSubmit={submit}>
    <label>Mật khẩu hiện tại<input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} /></label>
    <label>Mật khẩu mới<input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /><small>Từ 12 đến 128 ký tự, khác mật khẩu hiện tại.</small></label>
    <label>Nhập lại mật khẩu mới<input name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
    {error && <div className="notice error" role="alert">{error}</div>}
    <button className="primary" disabled={busy}><Check size={17} />Đổi mật khẩu</button>
  </form></section>;
}
