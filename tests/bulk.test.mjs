import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkRepository } from '../lib/bulk-repository.mjs';
import { batchInput } from '../lib/bulk-policy.mjs';
import { runBulkTarget } from '../lib/bulk-service.mjs';
import { pageActionRepository } from '../lib/page-actions.mjs';
import { videoRepository } from '../lib/video-repository.mjs';
import { startVideo, transferVideo, finishVideo } from '../lib/video-service.mjs';
import { HubError } from '../lib/meta.mjs';
import { COLLECTIONS } from '../lib/firebase/collections.mjs';
import { createMockFirestore } from './helpers/firebase-mock.mjs';

const user = { id: 'staff', name: 'Local' };
const pages = [{ id: '12345', name: 'Local A' }, { id: '99999', name: 'Local B' }];

function fixture() {
  const db = createMockFirestore({
    [COLLECTIONS.users]: {
      staff: { id: 'staff', name: 'Local', username: 'local', owner: 0 },
      other: { id: 'other', name: 'Other', username: 'other', owner: 0 },
    },
    [COLLECTIONS.pages]: {
      '12345': { id: '12345', connection_id: 'local', name: 'Local A', status: 'available' },
      '99999': { id: '99999', connection_id: 'local', name: 'Local B', status: 'available' },
    },
  });
  return {
    db,
    repo: bulkRepository(db, 'a'.repeat(64), 'staff'),
    other: bulkRepository(db, 'a'.repeat(64), 'other'),
    context: (t) => ({ pageId: t.page_id, userId: 'staff', version: 'v25.0', token: 'MOCK' }),
    deps: (t, write) => ({
      actions: pageActionRepository(db, user, t.page_id),
      videos: videoRepository(db, 'a'.repeat(64), user, t.page_id),
      photos: async () => [],
      publish: async (c, i, r) => {
        const { runOutbound } = await import('../lib/outbound-service.mjs');
        return runOutbound(c, i, r, { write });
      },
    }),
  };
}

const payload = { kind: 'photos', text: 'PRIVATE COMMON CONTENT', title: '', files: [], scheduledAt: null };
async function create(f, p = payload, media = []) {
  return f.repo.create(crypto.randomUUID(), 'local-hash', p, pages, media, Date.now() + 86400000);
}

test('Common post validation prevents foreign-shaped IDs, duplicate Pages, mixed files and invalid schedules', () => {
  assert.equal(batchInput({ pageIds: ['12345', '99999'], kind: 'photos', text: 'x', files: [] }).pageIds.length, 2);
  for (const patch of [
    { pageIds: [] },
    { pageIds: ['12345', '12345'] },
    { pageIds: ['../123'] },
    { kind: 'mixed' },
    { files: [{ size: 1, type: 'video/mp4' }] },
    { scheduledAt: 1 },
  ]) {
    assert.throws(() => batchInput({ pageIds: ['12345'], kind: 'photos', text: 'x', files: [], ...patch }));
  }
});

test('Firestore bulk repository retries only a failed Page and never publishes a successful Page again', async () => {
  const f = fixture();
  const b = await create(f);
  const targets = await f.repo.targets(b.id);
  const writes = [];
  let fail = true;
  const write = async (v, path) => {
    writes.push(path);
    if (path.startsWith('99999') && fail) throw new HubError('denied', 403, 'permission');
    return { id: path.startsWith('12345') ? '12345_1' : '99999_2' };
  };
  for (const t of targets) await runBulkTarget(b, t, f.context(t), f.repo, f.deps(t, write));
  const first = await f.repo.targets(b.id);
  assert.deepEqual(first.map((t) => t.status), ['succeeded', 'failed']);
  await assert.rejects(f.repo.retry(first[0].id), (e) => e.status === 409);
  await f.repo.retry(first[1].id);
  fail = false;
  for (const t of await f.repo.targets(b.id)) {
    await runBulkTarget(b, t, f.context(t), f.repo, f.deps(t, write));
  }
  assert.equal(writes.filter((p) => p.startsWith('12345')).length, 1);
  assert.equal(writes.filter((p) => p.startsWith('99999')).length, 2);
  assert.ok((await f.repo.targets(b.id)).every((t) => t.status === 'succeeded'));
  assert.ok(!Object.values(f.db._dump(COLLECTIONS.bulkPosts))[0].payload.includes('PRIVATE COMMON CONTENT'));
});

test('Uncertain delivery and a stale in-flight lease cannot be retried automatically', async () => {
  const f = fixture();
  const b = await create(f);
  const t = (await f.repo.targets(b.id))[0];
  let writes = 0;
  const deps = f.deps(t, async () => {
    writes++;
    throw new HubError('lost', 503, 'delivery_unknown');
  });
  await runBulkTarget(b, t, f.context(t), f.repo, deps);
  const unknown = await f.repo.target(b.id, t.id);
  assert.equal(unknown.status, 'unknown');
  await assert.rejects(f.repo.retry(t.id));
  await runBulkTarget(b, unknown, f.context(t), f.repo, deps);
  assert.equal(writes, 1);

  const second = (await f.repo.targets(b.id))[1];
  await f.repo.claimTarget(second.id, 'pending');
  await f.db.collection(COLLECTIONS.bulkTargets).doc(second.id).update({ lease_expires: 0 });
  const result = await runBulkTarget(
    b,
    await f.repo.target(b.id, second.id),
    f.context(second),
    f.repo,
    f.deps(second, async () => { throw new Error('must not write'); })
  );
  assert.equal(result.state, 'unknown');
});

test('Concurrent workers claim one Page once and can reconcile a saved Facebook success after interruption', async () => {
  const f = fixture();
  const b = await create(f);
  const t = (await f.repo.targets(b.id))[0];
  let release;
  let writes = 0;
  const wait = new Promise((r) => { release = r; });
  const deps = f.deps(t, async () => {
    writes++;
    await wait;
    return { id: '12345_1' };
  });
  const first = runBulkTarget(b, t, f.context(t), f.repo, deps);
  while (!writes) await new Promise((r) => setTimeout(r, 1));
  await assert.rejects(runBulkTarget(b, t, f.context(t), f.repo, deps), (e) => e.kind === 'busy');
  release();
  await first;

  await f.db.collection(COLLECTIONS.bulkTargets).doc(t.id).update({ status: 'processing', lease_expires: 0 });
  const result = await runBulkTarget(b, await f.repo.target(b.id, t.id), f.context(t), f.repo, deps);
  assert.equal(result.state, 'succeeded');
  assert.equal(writes, 1);
});

test('Batch ownership and media lease tokens survive concurrent or interrupted upload attempts', async () => {
  const f = fixture();
  const b = await create(f, { ...payload, files: [{ name: 'x.png' }] }, [{ key: 'private-key', name: 'x.png' }]);
  assert.equal(await f.other.get(b.id), null);
  assert.equal(await f.other.target(b.id, (await f.repo.targets(b.id))[0].id), null);
  const old = await f.repo.lockMedia(b.id);
  assert.ok(old);
  assert.equal(await f.repo.lockMedia(b.id), null);
  await f.db.collection(COLLECTIONS.bulkPosts).doc(b.id).update({ updated: '2020-01-01' });
  const fresh = await f.repo.lockMedia(b.id);
  assert.ok(fresh && fresh !== old);
  await f.repo.releaseMedia(b.id, old);
  assert.equal((await f.repo.get(b.id)).upload_lock, fresh);
  await assert.rejects(f.repo.saveMedia(b.id, [], 'ready', old));
  await f.repo.saveMedia(b.id, [], 'ready', fresh);
  assert.equal((await f.repo.get(b.id)).status, 'ready');
});

test('One stored video drives separate, bounded Page upload sessions and submits each once', async () => {
  const f = fixture();
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, ...Array(20).fill(0)]);
  const file = { name: 'local.mp4', size: 32, type: 'video/mp4', hash: 'a'.repeat(64) };
  const b = await create(f, { kind: 'video', text: 'video', title: 'Local', files: [file], scheduledAt: null }, [{ ...file, key: 'one-shared-object' }]);
  const lease = await f.repo.lockMedia(b.id);
  await f.repo.saveMedia(b.id, b.media, 'ready', lease);
  const ready = await f.repo.get(b.id);
  const calls = [];
  for (const original of await f.repo.targets(b.id)) {
    const write = async (v, path, token, body) => {
      const phase = body.get('upload_phase');
      calls.push(`${path}:${phase}`);
      if (phase === 'start') return { video_id: `${original.page_id}7`, upload_session_id: '987', start_offset: '0', end_offset: '16' };
      if (phase === 'transfer') {
        return body.get('start_offset') === '0'
          ? { start_offset: '16', end_offset: '32' }
          : { start_offset: '32', end_offset: '32' };
      }
      return { success: true };
    };
    const deps = {
      ...f.deps(original, write),
      range: async (m, offset, length) => {
        assert.equal(m.key, 'one-shared-object');
        assert.equal(length, 16);
        return bytes.slice(offset, offset + length).buffer;
      },
      start: (c, i, r) => startVideo(c, i, r, write),
      transfer: (c, row, o, data, r) => transferVideo(c, row, o, data, r, write),
      finish: (c, row, r) => finishVideo(c, row, r, write),
    };
    let t = original;
    for (let n = 0; n < 5 && t.status !== 'succeeded'; n++) {
      await runBulkTarget(ready, t, f.context(t), f.repo, deps);
      t = await f.repo.target(b.id, t.id);
    }
    assert.equal(t.status, 'succeeded');
    assert.equal(JSON.parse(t.result).state, 'submitted');
  }
  assert.equal(calls.length, 8);
  assert.equal(calls.filter((p) => p.startsWith('12345')).length, 4);
  assert.equal(calls.filter((p) => p.startsWith('99999')).length, 4);
});
