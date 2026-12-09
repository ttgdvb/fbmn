import test from 'node:test';
import assert from 'node:assert/strict';
import { manageAccounts } from '../lib/accounts.ts';
import { COLLECTIONS, pageAccessDocId } from '../lib/firebase/collections.mjs';
import { createMockFirestore } from './helpers/firebase-mock.mjs';

function fixture() {
  const db = createMockFirestore({
    [COLLECTIONS.users]: {
      owner: {
        id: 'owner',
        name: 'Owner',
        username: 'owner',
        salt: 'salt',
        password_hash: 'hash',
        owner: 1,
        active: 1,
        must_change_password: 0,
        created: 'now',
        last_login: null,
        deleted_at: null,
        session_version: 1,
      },
      staff: {
        id: 'staff',
        name: 'Original name',
        username: 'staff',
        salt: 'salt',
        password_hash: 'hash',
        owner: 0,
        active: 1,
        must_change_password: 0,
        created: 'now',
        last_login: null,
        deleted_at: null,
        session_version: 1,
      },
      other: {
        id: 'other',
        name: 'Other',
        username: 'other',
        salt: 'salt',
        password_hash: 'hash',
        owner: 0,
        active: 1,
        must_change_password: 0,
        created: 'now',
        last_login: null,
        deleted_at: null,
        session_version: 1,
      },
    },
    [COLLECTIONS.usernames]: {
      owner: { userId: 'owner', deletedAt: null },
      staff: { userId: 'staff', deletedAt: null },
      other: { userId: 'other', deletedAt: null },
    },
    [COLLECTIONS.pages]: {
      '12345': {
        id: '12345',
        connection_id: 'local',
        name: 'Local',
        tasks: '[]',
        status: 'available',
        last_sync: 'now',
      },
    },
    [COLLECTIONS.pageAccess]: {
      [pageAccessDocId('staff', '12345')]: {
        user_id: 'staff',
        page_id: '12345',
        role: 'manager',
        can_publish: 1,
        can_message: 1,
        updated: 'now',
      },
    },
    [COLLECTIONS.sessions]: {
      'local-session': { hash: 'local-session', user_id: 'staff', expires: 9999999999999, session_version: 1 },
    },
    [COLLECTIONS.pageActions]: {
      'historic-action': {
        id: 'historic-action',
        user_id: 'staff',
        page_id: '12345',
        kind: 'publish',
        request_hash: 'hash',
        status: 'succeeded',
        result: '{}',
        created: 'now',
        updated: 'now',
      },
    },
    [COLLECTIONS.postDrafts]: {
      'historic-draft': {
        id: 'historic-draft',
        page_id: '12345',
        user_id: 'staff',
        content: 'encrypted-content',
        media: [],
        created: 'now',
        updated: 'now',
      },
    },
    [COLLECTIONS.auditLog]: {
      'historic-audit': {
        id: 'historic-audit',
        actor_id: 'staff',
        actor_name: 'Original name',
        action: 'Test history',
        subject: 'staff',
        detail: '',
        created: 'now',
      },
    },
  });

  return {
    db,
    owner: { id: 'owner', name: 'Owner', owner: 1 },
    staff: { id: 'staff', name: 'Original name', owner: 0 },
    run(actor, input) {
      return manageAccounts(db, actor, input);
    },
  };
}

const edit = (patch = {}) => ({
  action: 'updateUser',
  userId: 'staff',
  name: 'Tên đã sửa',
  username: 'staff',
  originalName: 'Original name',
  originalUsername: 'staff',
  ...patch,
});

test('Editing names preserves Page grants, credentials and sessions; renaming the login revokes sessions', async () => {
  const f = fixture();
  await f.run(f.owner, edit());
  let row = (await f.db.collection(COLLECTIONS.users).doc('staff').get()).data();
  assert.equal(row.name, 'Tên đã sửa');
  assert.equal(row.password_hash, 'hash');
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.sessions)).length, 1);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.pageAccess)).length, 1);

  await f.run(f.owner, edit({ name: 'Tên đã sửa', username: '  Staff.New  ', originalName: 'Tên đã sửa' }));
  row = (await f.db.collection(COLLECTIONS.users).doc('staff').get()).data();
  assert.equal(row.username, 'staff.new');
  assert.equal(row.owner, 0);
  assert.equal(row.session_version, 2);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.sessions)).length, 0);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.pageActions)).length, 1);

  const usernames = f.db._dump(COLLECTIONS.usernames);
  assert.equal(usernames.staff, undefined);
  assert.equal(usernames['staff.new'].userId, 'staff');

  const audits = Object.values(f.db._dump(COLLECTIONS.auditLog)).filter(
    (a) => a.action === 'Sửa thông tin tài khoản'
  );
  const latest = audits[audits.length - 1];
  assert.equal(JSON.parse(latest.detail).before.username, 'staff');
  assert.equal(JSON.parse(latest.detail).after.username, 'staff.new');
});

test('Invalid, duplicate or stale account edits have no side effects, including reserved deleted usernames', async () => {
  const f = fixture();
  for (const patch of [
    { name: '' },
    { name: 'x'.repeat(81) },
    { username: '!!' },
    { username: 'other' },
    { originalName: 'stale' },
  ]) {
    await assert.rejects(f.run(f.owner, edit(patch)), (e) => [400, 409].includes(e.status));
  }

  await f.run(f.owner, { action: 'deleteUser', userId: 'other' });
  await assert.rejects(f.run(f.owner, edit({ username: 'other' })), (e) => e.status === 409);

  const row = (await f.db.collection(COLLECTIONS.users).doc('staff').get()).data();
  assert.equal(row.name, 'Original name');
  assert.equal(row.username, 'staff');
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.sessions)).length, 1);
});

test('Soft deletion atomically revokes sessions and Page rights while retaining every historic record', async () => {
  const f = fixture();
  await f.run(f.owner, { action: 'deleteUser', userId: 'staff' });
  const row = (await f.db.collection(COLLECTIONS.users).doc('staff').get()).data();
  assert.ok(row.deleted_at);
  assert.equal(row.active, 0);
  assert.equal(row.username, 'staff');
  assert.equal(row.session_version, 2);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.sessions)).length, 0);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.pageAccess)).length, 0);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.pageActions)).length, 1);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.postDrafts)).length, 1);
  assert.equal(f.db._dump(COLLECTIONS.auditLog)['historic-audit'].actor_name, 'Original name');

  await f.run(f.owner, { action: 'deleteUser', userId: 'staff' });
  const softDeletes = Object.values(f.db._dump(COLLECTIONS.auditLog)).filter(
    (a) => a.action === 'Xóa mềm tài khoản'
  );
  assert.equal(softDeletes.length, 1);
});

test('Deleted employees cannot be edited, unlocked, reset or granted Page access; restoration returns them locked without rights', async () => {
  const f = fixture();
  await f.run(f.owner, { action: 'deleteUser', userId: 'staff' });
  for (const action of [
    edit(),
    { action: 'setUserActive', userId: 'staff', active: true },
    { action: 'resetUserPassword', userId: 'staff', password: 'Local-testing-2026!' },
    { action: 'savePermissions', userId: 'staff', grants: [{ pageId: '12345', role: 'viewer', canPublish: true }] },
  ]) {
    await assert.rejects(f.run(f.owner, action), (e) => e.status === 409);
  }

  await f.run(f.owner, { action: 'restoreUser', userId: 'staff' });
  const row = (await f.db.collection(COLLECTIONS.users).doc('staff').get()).data();
  assert.equal(row.deleted_at, null);
  assert.equal(row.active, 0);
  assert.equal(row.must_change_password, 1);
  assert.equal(row.username, 'staff');
  assert.equal(row.session_version, 3);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.pageAccess)).length, 0);
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.sessions)).length, 0);
  await assert.rejects(f.run(f.owner, { action: 'restoreUser', userId: 'staff' }), (e) => e.status === 409);
});

test('Only the original owner manages account lifecycle, and employee administration cannot alter or delete that owner', async () => {
  const f = fixture();
  for (const action of [
    edit(),
    { action: 'deleteUser', userId: 'staff' },
    { action: 'restoreUser', userId: 'staff' },
  ]) {
    await assert.rejects(f.run(f.staff, action), (e) => e.status === 403);
  }
  for (const action of [
    edit({ userId: 'owner' }),
    { action: 'deleteUser', userId: 'owner' },
    { action: 'restoreUser', userId: 'owner' },
  ]) {
    await assert.rejects(f.run(f.owner, action), (e) => e.status === 403);
  }
  await assert.rejects(f.run(f.owner, { action: 'deleteUser', userId: 'missing' }), (e) => e.status === 404);
  assert.equal((await f.db.collection(COLLECTIONS.users).doc('owner').get()).data().owner, 1);
});
