import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestUsername, generateTemporaryPassword } from '../lib/account-setup.mjs';

test('Vietnamese names produce editable login suggestions accepted by the existing username policy', () => {
  assert.equal(suggestUsername(' Nguyễn Văn An '),'nguyen.van.an');
  assert.equal(suggestUsername('Đặng Thị Hồng'),'dang.thi.hong');
  assert.equal(suggestUsername('An'),'nv.an');
  for (const name of ['Đặng Thị Hồng','An','A'.repeat(100),'Nguyễn / Văn -- An']) assert.match(suggestUsername(name),/^[a-z0-9][a-z0-9_.@-]{2,63}$/);
});

test('Empty or unsupported names do not invent a usable account identity', () => {
  assert.equal(suggestUsername('   '),'');
  assert.equal(suggestUsername('🙂'),'');
});

test('Temporary passwords are fresh and fit the accepted account password limits', () => {
  const passwords = Array.from({ length: 20 },generateTemporaryPassword);
  for (const password of passwords) assert.match(password,/^[A-Za-z0-9_-]{20}$/);
  assert.equal(new Set(passwords).size,passwords.length);
});
