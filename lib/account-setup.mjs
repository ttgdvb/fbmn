export function suggestUsername(name) {
  const value = String(name).normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 55).replace(/\.+$/g, '');
  return !value ? '' : value.length < 3 ? `nv.${value}` : value;
}

export function generateTemporaryPassword() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, byte => alphabet[byte & 63]).join('');
}
