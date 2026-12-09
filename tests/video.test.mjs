import test from 'node:test';
import assert from 'node:assert/strict';
import { videoRepository } from '../lib/video-repository.mjs';
import { startVideo, transferVideo, finishVideo } from '../lib/video-service.mjs';
import { videoInput, videoOffsets, videoSignature } from '../lib/video-policy.mjs';
import { HubError } from '../lib/meta.mjs';
import { COLLECTIONS } from '../lib/firebase/collections.mjs';
import { createMockFirestore } from './helpers/firebase-mock.mjs';

const context = { pageId: '12345', userId: 'staff', version: 'v25.0', token: 'MOCK_TOKEN' };
const input = () => ({
  requestId: crypto.randomUUID(),
  name: 'local.mp4',
  size: 32,
  type: 'video/mp4',
  text: 'PRIVATE_CAPTION',
  title: 'Local video',
  fingerprint: 'a'.repeat(64),
});
const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, ...Array(20).fill(0)]);

function fixture() {
  const db = createMockFirestore({
    [COLLECTIONS.users]: {
      staff: { id: 'staff', name: 'Local', username: 'local', owner: 0 },
      other: { id: 'other', name: 'Other', username: 'other', owner: 0 },
    },
    [COLLECTIONS.pages]: {
      '12345': { id: '12345', connection_id: 'local', name: 'Local', status: 'available' },
      '99999': { id: '99999', connection_id: 'local', name: 'Other', status: 'available' },
    },
  });
  return {
    db,
    repo: videoRepository(db, 'a'.repeat(64), { id: 'staff', name: 'Local' }, '12345'),
    other: videoRepository(db, 'a'.repeat(64), { id: 'other', name: 'Other' }, '12345'),
    crossPage: videoRepository(db, 'a'.repeat(64), { id: 'staff', name: 'Local' }, '99999'),
  };
}

function provider() {
  const calls = [];
  return {
    calls,
    write: async (v, path, token, body) => {
      assert.equal(path, '12345/videos');
      calls.push(body);
      switch (body.get('upload_phase')) {
        case 'start':
          return { video_id: '777', upload_session_id: '987654', start_offset: '0', end_offset: '16' };
        case 'transfer':
          assert.equal(body.get('video_file_chunk').size, 16);
          return body.get('start_offset') === '0'
            ? { start_offset: '16', end_offset: '32' }
            : { start_offset: '32', end_offset: '32' };
        case 'finish':
          assert.equal(body.get('description'), 'PRIVATE_CAPTION');
          return { success: true };
      }
    },
  };
}

async function uploaded(repo, p) {
  const i = input();
  await startVideo(context, i, repo, p.write);
  await transferVideo(context, await repo.get(i.requestId), 0, bytes.slice(0, 16).buffer, repo, p.write);
  await transferVideo(context, await repo.get(i.requestId), 16, bytes.slice(16).buffer, repo, p.write);
  return i;
}

test('Firestore video repository uploads two chunks and submits once; caption and Meta session are encrypted', async () => {
  const f = fixture();
  const p = provider();
  const i = await uploaded(f.repo, p);
  const result = await finishVideo(context, await f.repo.get(i.requestId), f.repo, p.write);
  assert.equal(result.state, 'submitted');
  assert.equal(result.uploaded, 32);
  assert.equal(p.calls.length, 4);
  assert.equal((await finishVideo(context, await f.repo.get(i.requestId), f.repo, p.write)).repeated, true);
  assert.equal(p.calls.length, 4);

  const raw = Object.values(f.db._dump(COLLECTIONS.videoUploads))[0];
  assert.ok(!JSON.stringify(raw).includes('PRIVATE_CAPTION'));
  assert.ok(!raw.session.includes('987654'));
  assert.ok(!JSON.stringify(result).includes('session'));

  const actions = Object.values(f.db._dump(COLLECTIONS.pageActions));
  const audits = Object.values(f.db._dump(COLLECTIONS.auditLog));
  assert.equal(actions[0].status, 'succeeded');
  assert.equal(audits[0].action, 'Đăng video Page');
});

test('Restarting the same key cannot create a second Meta session or change the file', async () => {
  const f = fixture();
  const p = provider();
  const i = input();
  await startVideo(context, i, f.repo, p.write);
  await startVideo(context, i, f.repo, p.write);
  assert.equal(p.calls.length, 1);
  await assert.rejects(startVideo(context, { ...i, name: 'changed.mp4' }, f.repo, p.write), (e) => e.status === 409);
  assert.equal(p.calls.length, 1);
  assert.equal(await f.other.get(i.requestId), null);
  assert.equal(await f.crossPage.get(i.requestId), null);
});

test('Missing, oversized, invalid-format files and impossible offsets are rejected', () => {
  for (const patch of [{ size: 0 }, { size: 513 * 1024 * 1024 }, { name: 'bad.exe' }, { fingerprint: 'bad' }, { scheduledAt: 1 }]) {
    assert.throws(() => videoInput({ ...input(), ...patch }));
  }
  assert.throws(() => videoOffsets({ start_offset: 0, end_offset: 17 * 1024 * 1024 }, 512 * 1024 * 1024));
  assert.throws(() => videoOffsets({ start_offset: 16, end_offset: 16 }, 32));
  assert.throws(() => videoSignature(new Uint8Array(20)));
  assert.doesNotThrow(() => videoSignature(bytes));
});

test('Wrong chunk order, concurrent lease, and incomplete uploads cannot reach publication', async () => {
  const f = fixture();
  const p = provider();
  const i = input();
  await startVideo(context, i, f.repo, p.write);
  const row = await f.repo.get(i.requestId);
  await assert.rejects(transferVideo(context, row, 16, bytes.slice(0, 16).buffer, f.repo, p.write));
  await assert.rejects(finishVideo(context, row, f.repo, p.write));
  assert.equal(await f.repo.claim(i.requestId, 'uploading', 'transferring', 0), true);
  await assert.rejects(transferVideo(context, row, 0, bytes.slice(0, 16).buffer, f.repo, p.write));
  assert.equal(p.calls.length, 1);
});

test('A lost finish response is never retried and remains explicitly unknown', async () => {
  const f = fixture();
  const p = provider();
  const i = await uploaded(f.repo, p);
  let finishCalls = 0;
  const fail = async () => {
    finishCalls++;
    throw new HubError('lost', 503, 'delivery_unknown');
  };
  await assert.rejects(finishVideo(context, await f.repo.get(i.requestId), f.repo, fail), (e) => e.kind === 'delivery_unknown');
  await assert.rejects(finishVideo(context, await f.repo.get(i.requestId), f.repo, fail), (e) => e.kind === 'delivery_unknown');
  assert.equal(finishCalls, 1);
  assert.equal(Object.values(f.db._dump(COLLECTIONS.pageActions))[0].status, 'unknown');
});

test('A failed transfer never sends finish; schedule is included only in the final request', async () => {
  const f = fixture();
  const p = provider();
  const i = { ...input(), scheduledAt: Date.now() + 3600000 };
  await startVideo(context, i, f.repo, p.write);
  await assert.rejects(
    transferVideo(context, await f.repo.get(i.requestId), 0, bytes.slice(0, 16).buffer, f.repo, async () => {
      throw new Error('network');
    }),
    (e) => e.kind === 'upload_failed'
  );
  assert.equal((await f.repo.get(i.requestId)).state, 'failed');
  await assert.rejects(finishVideo(context, await f.repo.get(i.requestId), f.repo, p.write));
  assert.equal(p.calls.length, 1);

  const g = fixture();
  const q = provider();
  const j = await uploaded(g.repo, q);
  const row = await g.repo.get(j.requestId);
  row.payload.scheduledAt = Date.now() + 3600000;
  await finishVideo(context, row, g.repo, async (v, path, t, body) => {
    assert.equal(body.get('published'), 'false');
    assert.ok(Number(body.get('scheduled_publish_time')) > Date.now() / 1000);
    return { success: true };
  });
});
