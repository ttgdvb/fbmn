import test from 'node:test';
import assert from 'node:assert/strict';
import { HubError } from '../lib/meta.mjs';
import { runPostMutation } from '../lib/post-mutations.mjs';
import { cachedUnread, unreadRepository, readPageUnread, unreadSummary } from '../lib/unread-service.mjs';
import { readConversations, metaDelete } from '../lib/social-api.mjs';
import { pageActionRepository } from '../lib/page-actions.mjs';
import { COLLECTIONS } from '../lib/firebase/collections.mjs';
import { createMockFirestore } from './helpers/firebase-mock.mjs';

const context = { pageId: '12345', userId: 'staff', version: 'v25.0', token: 'MOCK' };

function fixture() {
  const db = createMockFirestore({
    [COLLECTIONS.users]: { staff: { id: 'staff', name: 'Staff', username: 'staff', owner: 0 } },
    [COLLECTIONS.pages]: { '12345': { id: '12345', connection_id: 'local', name: 'Local', status: 'available' } },
  });
  return {
    db,
    actions: pageActionRepository(db, { id: 'staff', name: 'Staff' }, '12345'),
    unread: unreadRepository(db),
  };
}

const input = (action) => ({
  action,
  requestId: crypto.randomUUID(),
  postId: '12345_99',
  originalText: 'Original',
  text: 'Updated',
});

test('Edit/delete reserve Firestore action IDs, verify Page ownership, audit correctly and replay success without another Graph call', async () => {
  const f = fixture();
  const writes = [];
  const read = async () => ({ id: '12345_99', from: { id: '12345' }, message: 'Original' });
  const deps = {
    read,
    write: async (...args) => { writes.push(['POST', ...args]); return { success: true }; },
    remove: async (...args) => { writes.push(['DELETE', ...args]); return { success: true }; },
  };
  for (const action of ['edit-post', 'delete-post']) {
    const i = input(action);
    assert.equal((await runPostMutation(context, i, f.actions, deps)).ok, true);
    assert.equal((await runPostMutation(context, i, f.actions, deps)).repeated, true);
    await assert.rejects(runPostMutation(context, { ...i, postId: '12345_100' }, f.actions, deps), (e) => e.status === 409);
  }
  assert.deepEqual(writes.map((x) => x[0]), ['POST', 'DELETE']);
  assert.deepEqual(writes[0][4], { message: 'Updated' });
  const audits = Object.values(f.db._dump(COLLECTIONS.auditLog)).filter((a) =>
    ['Sửa bài Page', 'Xóa bài Page'].includes(a.action)
  );
  assert.equal(audits.length, 2);
});

test('Foreign posts and stale text are rejected before any reservation or write', async () => {
  const f = fixture();
  for (const result of [
    { id: '12345_99', from: { id: '999' }, message: 'Original' },
    { id: '12345_99', from: { id: '12345' }, message: 'Changed elsewhere' },
  ]) {
    await assert.rejects(
      runPostMutation(context, input('edit-post'), f.actions, {
        read: async () => result,
        write: async () => { throw new Error('Must not write'); },
      }),
      (e) => [403, 409].includes(e.status)
    );
  }
  assert.equal(Object.keys(f.db._dump(COLLECTIONS.pageActions)).length, 0);
});

test('Unknown edits/deletes never resend; missing success is uncertain and provider denials remain explicit', async () => {
  for (const action of ['edit-post', 'delete-post']) {
    for (const failure of ['timeout', 'empty', 'denial']) {
      const f = fixture();
      let calls = 0;
      const perform = async () => {
        calls++;
        if (failure === 'timeout') throw new HubError('Lost', 503, 'delivery_unknown');
        if (failure === 'denial') throw new HubError('Sensitive provider content', 403, 'permission');
        return {};
      };
      const i = input(action);
      const deps = {
        read: async () => ({ id: i.postId, from: { id: '12345' }, message: 'Original' }),
        write: perform,
        remove: perform,
      };
      await assert.rejects(
        runPostMutation(context, i, f.actions, deps),
        (e) => (failure === 'denial' ? e.status === 403 && !e.message.includes('Sensitive') : e.kind === 'delivery_unknown')
      );
      await assert.rejects(runPostMutation(context, i, f.actions, deps));
      assert.equal(calls, 1);
    }
  }
});

test('DELETE transport uses the fixed Graph host, no request body or token URL, and refuses redirects', async () => {
  let calls = 0;
  await metaDelete('v25.0', '12345_99', 'MOCK', async (url, o) => {
    calls++;
    assert.equal(url, 'https://graph.facebook.com/v25.0/12345_99');
    assert.equal(o.method, 'DELETE');
    assert.equal(o.body, undefined);
    assert.equal(o.headers.Authorization, 'Bearer MOCK');
    assert.equal(o.redirect, 'manual');
    return Response.json({ success: true });
  });
  await assert.rejects(
    metaDelete('v25.0', '12345_99', 'MOCK', async () => {
      calls++;
      return new Response('', { status: 302, headers: { location: 'https://untrusted.invalid' } });
    }),
    (e) => e.kind === 'delivery_unknown'
  );
  assert.equal(calls, 2);
});

const thread = (id, n, page = '12345') => ({
  id,
  unread_count: n,
  participants: { data: [{ id: page }, { id: '777', name: 'Local' }] },
});

test('Unread message totals always sum complete conversation pagination, distinguishing zero and unavailable data', async () => {
  assert.equal(
    await readPageUnread(context, async (v, path) => {
      assert.ok(path.startsWith('12345/conversations?'));
      return { data: [] };
    }),
    0
  );
  let calls = 0;
  const n = await readPageUnread(context, async (v, path) => {
    calls++;
    assert.ok(path.startsWith('12345/conversations?'));
    if (calls === 1) {
      return { data: [thread('a', 2)], paging: { next: 'https://untrusted.invalid', cursors: { after: 'cursor' } } };
    }
    assert.ok(path.includes('after=cursor'));
    return { data: [thread('a', 2), thread('b', 3)] };
  });
  assert.equal(n, 5);
  assert.equal(calls, 2);
  await assert.rejects(readPageUnread(context, async () => ({ data: [thread('a', undefined)] })));
  await assert.rejects(readPageUnread(context, async () => ({ data: [thread('a', 2, '999')] })));
  await assert.rejects(readPageUnread(context, async () => ({ data: [], paging: { next: 'remote', cursors: { after: 'same' } } })));
});

test('Conversation unread values are optional; an unsupported count field falls back without hiding the inbox', async () => {
  let calls = 0;
  const data = await readConversations(context, '', async () => {
    if (++calls === 1) throw new HubError('Unsupported field', 502, 'provider', 100);
    return { data: [thread('a', undefined)] };
  });
  assert.equal(calls, 2);
  assert.equal(data.conversations[0].unread, null);
  const valid = await readConversations(context, '', async () => ({ data: [thread('a', 7), thread('b', -1)] }));
  assert.equal(valid.conversations[0].unread, 7);
  assert.equal(valid.conversations[1].unread, null);
});

test('Shared Firestore unread cache coalesces requests, refreshes after a webhook and never treats failures as zero', async () => {
  const f = fixture();
  let calls = 0;
  let release;
  const wait = new Promise((r) => { release = r; });
  const load = async () => { calls++; await wait; return 4; };
  const first = cachedUnread('12345', 1, f.unread, load);
  while (!calls) await new Promise((r) => setTimeout(r, 1));
  assert.equal((await cachedUnread('12345', 1, f.unread, load)).count, null);
  release();
  assert.equal((await first).count, 4);
  assert.equal((await cachedUnread('12345', 1, f.unread, load)).count, 4);
  assert.equal(calls, 1);

  assert.equal((await cachedUnread('12345', 2, f.unread, async () => { calls++; return 6; })).count, 6);
  assert.equal(calls, 2);
  const failed = await cachedUnread('12345', 3, f.unread, async () => { throw new HubError('No permission', 403, 'permission'); });
  assert.equal(failed.count, null);
  assert.equal(unreadSummary([failed]).complete, false);
  assert.deepEqual(unreadSummary([{ count: 0 }]), { total: 0, complete: true, knownPages: 1, totalPages: 1 });
});
