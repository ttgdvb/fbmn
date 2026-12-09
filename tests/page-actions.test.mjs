import test from 'node:test';
import assert from 'node:assert/strict';
import { pageActionRepository } from '../lib/page-actions.mjs';
import { runOutbound } from '../lib/outbound-service.mjs';
import { COLLECTIONS } from '../lib/firebase/collections.mjs';
import { createMockFirestore } from './helpers/firebase-mock.mjs';

function fixture() {
  const db = createMockFirestore({
    [COLLECTIONS.users]: {
      staff: { id: 'staff', name: 'Local test', username: 'local.test', owner: 0, created: 'now' },
    },
    [COLLECTIONS.pages]: {
      '12345': { id: '12345', connection_id: 'fixture', name: 'Local Page', tasks: '[]', selected: 0, branch: '', status: 'available', last_sync: 'now' },
    },
  });
  return {
    db,
    repository: pageActionRepository(db, { id: 'staff', name: 'Local test' }, '12345'),
  };
}

test('Firestore reserves one action, saves safe results and audit, and replays without posting twice', async () => {
  const { db, repository } = fixture();
  const request = { action: 'publish', requestId: crypto.randomUUID(), text: 'PRIVATE_BODY_NOT_STORED' };
  let writes = 0;
  const context = { pageId: '12345', userId: 'staff', version: 'v25.0', token: 'MOCK_TOKEN' };
  const deps = { write: async () => { writes++; return { id: '12345_99' }; } };

  assert.equal((await runOutbound(context, request, repository, deps)).ok, true);
  assert.equal((await runOutbound(context, request, repository, deps)).repeated, true);
  assert.equal(writes, 1);

  const actions = Object.values(db._dump(COLLECTIONS.pageActions));
  assert.equal(actions.length, 1);
  assert.equal(actions[0].status, 'succeeded');
  assert.equal(JSON.parse(actions[0].result).postId, '12345_99');

  const audits = Object.values(db._dump(COLLECTIONS.auditLog));
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'Đăng bài Page');
  assert.equal(JSON.stringify({ actions, audits }).includes(request.text), false);
  assert.equal(JSON.stringify({ actions, audits }).includes(context.token), false);
});

test('Firestore transaction uniqueness and per-Page 10/min rate limiting enforce bounds cleanly', async () => {
  const { db, repository } = fixture();
  const identity = { id: crypto.randomUUID(), kind: 'publish', hash: 'digest' };
  assert.equal(await repository.reserve(identity), true);
  assert.equal(await repository.reserve(identity), false);
  for (let i = 0; i < 9; i++) {
    assert.equal(await repository.reserve({ ...identity, id: crypto.randomUUID() }), true);
  }
  await assert.rejects(
    repository.reserve({ ...identity, id: crypto.randomUUID() }),
    (e) => e.status === 429
  );
  assert.equal(Object.keys(db._dump(COLLECTIONS.pageActions)).length, 10);
});
