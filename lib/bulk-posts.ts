import { getStorage } from './platform/storage';
import { database, isTrustedOrigin, secretKey, signedIn } from './core';
import { authorizedPage, limitedBody, pageToolsError } from './page-tools';
import { digest } from './security.mjs';
import { HubError } from './meta.mjs';
import {
  batchInput,
  targetView,
  bulkSummary,
  BULK_VIDEO_PART,
  BULK_TTL,
} from './bulk-policy.mjs';
import { bulkRepository } from './bulk-repository.mjs';
import { runBulkTarget } from './bulk-service.mjs';
import { pageActionRepository } from './page-actions.mjs';
import { videoRepository } from './video-repository.mjs';
import { uploadId, videoSignature } from './video-policy.mjs';
import { validatePhotos, blobHash } from './social-media.mjs';
import { auditStatement } from './accounts';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const json = (data: unknown) =>
  Response.json(data, {
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });

const bucket = () => getStorage();
const repository = (user: Row) => bulkRepository(database(), secretKey(), user.id);

async function owned(repo: Row, id: unknown) {
  const batch = await repo.get(uploadId(id));
  if (!batch) throw new HubError('Không có đợt đăng này trên tài khoản hiện tại.', 404);
  return batch;
}

async function allowedPages(user: Row) {
  if (user.owner) return null;
  return new Set(
    (
      await database()
        .prepare('SELECT page_id FROM page_access WHERE user_id=? AND can_publish=1')
        .bind(user.id)
        .all<{ page_id: string }>()
    ).results.map((p) => p.page_id)
  );
}

async function detail(user: Row, batch: Row, repo: Row) {
  const targets = await repo.targets(batch.id);
  const allowed = await allowedPages(user);
  if (allowed && !targets.some((t: Row) => allowed.has(t.page_id))) {
    throw new HubError('Tài khoản không còn quyền đăng trên các Page của đợt này.', 403);
  }
  const visible = targets.map((t: Row) =>
    !allowed || allowed.has(t.page_id)
      ? targetView(t)
      : {
          id: t.id,
          pageId: null,
          name: 'Page không còn được giao quyền',
          state: 'forbidden',
          result: null,
          error: 'Admin đã thu hồi quyền đăng.',
          attempts: t.attempts,
        }
  );
  const f = batch.media[0];
  return {
    id: batch.id,
    payload: batch.payload,
    status: batch.status,
    created: batch.created,
    expires: batch.expires,
    targets: visible,
    summary: bulkSummary(visible.map((t: Row) => ({ status: t.state }))),
    upload: {
      directUpload: bucket().supportsDirectUpload,
      received:
        batch.payload.kind === 'video'
          ? (f?.parts || []).reduce((n: number, p: Row) => n + p.size, 0)
          : batch.status === 'uploading'
            ? 0
            : batch.media.reduce((n: number, m: Row) => n + m.size, 0),
      nextPart: (f?.parts?.length || 0) + 1,
      partSize: BULK_VIDEO_PART,
    },
  };
}

async function assertMediaAccess(user: Row, batch: Row, repo: Row) {
  await detail(user, batch, repo);
  if (batch.expires < Date.now()) {
    throw new HubError('Tệp tạm của đợt đăng đã hết hạn 7 ngày. Tạo đợt mới.', 409);
  }
}

async function removeMedia(media: Row[]) {
  for (const m of media) {
    try {
      await bucket().delete(m.key);
      if (m.uploadId) await bucket().resumeMultipartUpload(m.key, m.uploadId).abort();
    } catch {
      /* Cleanup can be repeated without affecting Facebook posts. */
    }
  }
}

async function cleanupExpired(user: Row) {
  const rows = await database()
    .prepare(
      "SELECT id,media FROM bulk_posts WHERE user_id=? AND expires<? AND status<>'expired' LIMIT 20"
    )
    .bind(user.id, Date.now())
    .all<Row>();
  for (const row of rows.results) {
    await removeMedia(JSON.parse(row.media));
    await database()
      .prepare("UPDATE bulk_posts SET status='expired' WHERE id=? AND user_id=?")
      .bind(row.id, user.id)
      .run();
  }
}

async function uploadPhotos(r: Request, user: Row, batch: Row, repo: Row) {
  await assertMediaAccess(user, batch, repo);
  if (batch.status === 'ready') return json(await detail(user, batch, repo));
  const lease =
    batch.payload.kind === 'photos' ? await repo.lockMedia(batch.id) : null;
  if (!lease) {
    throw new HubError(
      'Tệp đang được tải ở màn khác hoặc đợt đăng không nhận ảnh.',
      409
    );
  }
  try {
    const bytes = await limitedBody(r, 26 * 1024 * 1024);
    const form = await new Response(bytes, {
      headers: { 'content-type': r.headers.get('content-type')! },
    }).formData();
    const photos = await validatePhotos(form.getAll('photos'));
    if (photos.length !== batch.media.length) {
      throw new HubError('Số ảnh không khớp đợt đăng đã xác nhận.');
    }
    for (let i = 0; i < photos.length; i++) {
      const f = photos[i];
      const m = batch.media[i];
      if (f.size !== m.size || f.type !== m.type || (await blobHash(f)) !== m.hash) {
        throw new HubError('Ảnh đã thay đổi. Tạo đợt mới hoặc chọn lại đúng ảnh gốc.');
      }
    }
    for (let i = 0; i < photos.length; i++) {
      await bucket().put(batch.media[i].key, await photos[i].arrayBuffer(), {
        httpMetadata: { contentType: photos[i].type },
      });
    }
    await repo.saveMedia(batch.id, batch.media, 'ready', lease);
    return json(await detail(user, await repo.get(batch.id), repo));
  } finally {
    await repo.releaseMedia(batch.id, lease);
  }
}

async function presignPhotos(user: Row, batch: Row, repo: Row) {
  await assertMediaAccess(user, batch, repo);
  if (batch.payload.kind !== 'photos') throw new HubError('Đợt này không nhận ảnh.');
  if (batch.status === 'ready') {
    return json({ directUpload: true, alreadyReady: true, batch: await detail(user, batch, repo) });
  }
  if (!bucket().supportsDirectUpload) return json({ directUpload: false, uploads: [] });
  const uploads = [];
  for (let i = 0; i < batch.media.length; i++) {
    const m = batch.media[i];
    const url = await bucket().presignPut(m.key, {
      contentType: m.type,
      contentLength: m.size,
      expiresInSeconds: 300,
    });
    if (!url) return json({ directUpload: false, uploads: [] });
    uploads.push({ index: i, url, contentType: m.type });
  }
  return json({ directUpload: true, uploads });
}

async function commitPhotos(user: Row, batch: Row, repo: Row) {
  await assertMediaAccess(user, batch, repo);
  if (batch.status === 'ready') return json(await detail(user, batch, repo));
  const lease =
    batch.payload.kind === 'photos' ? await repo.lockMedia(batch.id) : null;
  if (!lease) {
    throw new HubError(
      'Tệp đang được tải ở màn khác hoặc đợt đăng không nhận ảnh.',
      409
    );
  }
  try {
    batch = await repo.get(batch.id);
    const files: File[] = [];
    for (const m of batch.media) {
      const obj = await bucket().get(m.key);
      if (!obj || obj.size !== m.size) {
        throw new HubError('Ảnh chưa tải đủ lên kho lưu trữ. Vui lòng thử lại.', 409);
      }
      files.push(new File([await obj.arrayBuffer()], m.name, { type: m.type }));
    }
    await validatePhotos(files);
    for (let i = 0; i < files.length; i++) {
      if ((await blobHash(files[i])) !== batch.media[i].hash) {
        throw new HubError('Ảnh đã thay đổi. Tạo đợt mới hoặc chọn lại đúng ảnh gốc.');
      }
    }
    await repo.saveMedia(batch.id, batch.media, 'ready', lease);
    return json(await detail(user, await repo.get(batch.id), repo));
  } finally {
    await repo.releaseMedia(batch.id, lease);
  }
}

async function uploadVideoPart(r: Request, user: Row, batch: Row, repo: Row) {
  await assertMediaAccess(user, batch, repo);
  if (batch.payload.kind !== 'video') throw new HubError('Đợt này không nhận video.');
  if (batch.status === 'ready') return json(await detail(user, batch, repo));
  const part = Number(new URL(r.url).searchParams.get('part'));
  if (!Number.isInteger(part) || part < 1 || part > 64) {
    throw new HubError('Phần video chưa hợp lệ.');
  }
  const lease = await repo.lockMedia(batch.id);
  if (!lease) {
    throw new HubError(
      'Video đang được tải ở màn khác. Làm mới trạng thái rồi tiếp tục.',
      409
    );
  }
  try {
    batch = await repo.get(batch.id);
    const m = batch.media[0];
    m.parts ||= [];
    const expected = Math.min(BULK_VIDEO_PART, m.size - (part - 1) * BULK_VIDEO_PART);
    if (expected <= 0 || part > m.parts.length + 1) {
      throw new HubError('Phần video không đúng thứ tự.', 409);
    }
    const bytes = await limitedBody(r, expected);
    if (bytes.byteLength !== expected) throw new HubError('Phần video chưa tải đủ.');
    const hash = await blobHash(new Blob([bytes]));
    if (part <= m.parts.length) {
      if (m.parts[part - 1].hash !== hash) {
        throw new HubError('Phần video đã lưu có nội dung khác.', 409);
      }
      return json(await detail(user, batch, repo));
    }
    if (part === 1) {
      videoSignature(bytes);
      if ((await blobHash(new Blob([bytes.slice(0, 65536)]))) !== m.hash) {
        throw new HubError('Video không khớp tệp đã xác nhận. Chọn lại video gốc.');
      }
    }
    if (!m.uploadId) {
      const session = await bucket().createMultipartUpload(m.key, {
        httpMetadata: { contentType: m.type },
        customMetadata: { batch: batch.id },
      });
      m.uploadId = session.uploadId;
      await repo.saveMedia(batch.id, batch.media, 'uploading', lease, true);
    }
    const saved = await bucket().resumeMultipartUpload(m.key, m.uploadId).uploadPart(part, bytes);
    m.parts.push({ partNumber: part, etag: saved.etag, size: bytes.byteLength, hash });
    await repo.saveMedia(batch.id, batch.media, 'uploading', lease);
    return json(await detail(user, await repo.get(batch.id), repo));
  } finally {
    await repo.releaseMedia(batch.id, lease);
  }
}

async function presignVideoPart(user: Row, batch: Row, repo: Row, partInput: unknown) {
  await assertMediaAccess(user, batch, repo);
  if (batch.payload.kind !== 'video') throw new HubError('Đợt này không nhận video.');
  if (batch.status === 'ready') {
    return json({ directUpload: true, alreadyReady: true, batch: await detail(user, batch, repo) });
  }
  if (!bucket().supportsDirectUpload) return json({ directUpload: false });
  const part = Number(partInput);
  if (!Number.isInteger(part) || part < 1 || part > 64) {
    throw new HubError('Phần video chưa hợp lệ.');
  }
  const lease = await repo.lockMedia(batch.id);
  if (!lease) {
    throw new HubError(
      'Video đang được tải ở màn khác. Làm mới trạng thái rồi tiếp tục.',
      409
    );
  }
  try {
    batch = await repo.get(batch.id);
    const m = batch.media[0];
    m.parts ||= [];
    const expected = Math.min(BULK_VIDEO_PART, m.size - (part - 1) * BULK_VIDEO_PART);
    if (expected <= 0 || part > m.parts.length + 1) {
      throw new HubError('Phần video không đúng thứ tự.', 409);
    }
    if (!m.uploadId) {
      const session = await bucket().createMultipartUpload(m.key, {
        httpMetadata: { contentType: m.type },
        customMetadata: { batch: batch.id },
      });
      m.uploadId = session.uploadId;
      await repo.saveMedia(batch.id, batch.media, 'uploading', lease, true);
    }
    const url = await bucket().presignUploadPart(m.key, m.uploadId, part, {
      contentLength: expected,
      expiresInSeconds: 600,
    });
    if (!url) return json({ directUpload: false });
    return json({ directUpload: true, part, expected, url });
  } finally {
    await repo.releaseMedia(batch.id, lease);
  }
}

async function recordVideoPart(
  user: Row,
  batch: Row,
  repo: Row,
  partInput: unknown,
  hashInput: unknown
) {
  await assertMediaAccess(user, batch, repo);
  if (batch.payload.kind !== 'video') throw new HubError('Đợt này không nhận video.');
  if (batch.status === 'ready') return json(await detail(user, batch, repo));
  const part = Number(partInput);
  if (!Number.isInteger(part) || part < 1 || part > 64) {
    throw new HubError('Phần video chưa hợp lệ.');
  }
  const lease = await repo.lockMedia(batch.id);
  if (!lease) {
    throw new HubError(
      'Video đang được tải ở màn khác. Làm mới trạng thái rồi tiếp tục.',
      409
    );
  }
  try {
    batch = await repo.get(batch.id);
    const m = batch.media[0];
    m.parts ||= [];
    const expected = Math.min(BULK_VIDEO_PART, m.size - (part - 1) * BULK_VIDEO_PART);
    if (expected <= 0 || part > m.parts.length + 1) {
      throw new HubError('Phần video không đúng thứ tự.', 409);
    }
    if (!m.uploadId) throw new HubError('Chưa khởi tạo phiên tải video.', 409);
    const remoteParts = await bucket().listParts(m.key, m.uploadId);
    const remote = remoteParts.find((p) => p.partNumber === part);
    if (!remote || remote.size !== expected) {
      throw new HubError('Phần video chưa tải đủ lên kho lưu trữ.', 409);
    }
    if (part <= m.parts.length) {
      return json(await detail(user, batch, repo));
    }
    m.parts.push({
      partNumber: part,
      etag: remote.etag,
      size: remote.size,
      hash: typeof hashInput === 'string' ? hashInput.slice(0, 64) : '',
    });
    await repo.saveMedia(batch.id, batch.media, 'uploading', lease);
    return json(await detail(user, await repo.get(batch.id), repo));
  } finally {
    await repo.releaseMedia(batch.id, lease);
  }
}

async function completeVideo(user: Row, batch: Row, repo: Row) {
  await assertMediaAccess(user, batch, repo);
  if (batch.status === 'ready') return detail(user, batch, repo);
  const lease =
    batch.payload.kind === 'video' ? await repo.lockMedia(batch.id) : null;
  if (!lease) {
    throw new HubError('Đợt đăng không sẵn sàng hoàn tất video.', 409);
  }
  try {
    const m = batch.media[0];
    if (
      !m.uploadId ||
      (m.parts || []).reduce((n: number, p: Row) => n + p.size, 0) !== m.size
    ) {
      throw new HubError('Video chưa tải đủ.');
    }
    const existing = await bucket().head(m.key);
    if (!existing) {
      await bucket()
        .resumeMultipartUpload(m.key, m.uploadId)
        .complete(
          m.parts.map((p: Row) => ({ partNumber: p.partNumber, etag: p.etag }))
        );
    }
    const result = await bucket().head(m.key);
    if (result?.size !== m.size) {
      throw new HubError('Chưa xác nhận video đã tải đủ.', 502);
    }
    const sampleLength = Math.min(65536, m.size);
    const headObj = await bucket().get(m.key, {
      range: { offset: 0, length: sampleLength },
    });
    if (!headObj) throw new HubError('Không đọc được tệp video vừa tải.', 502);
    const headBytes = new Uint8Array(await headObj.arrayBuffer());
    try {
      videoSignature(headBytes);
      if ((await blobHash(new Blob([headBytes]))) !== m.hash) {
        throw new HubError('Video không khớp tệp đã xác nhận. Chọn lại video gốc.');
      }
    } catch (error) {
      await removeMedia(batch.media);
      throw error;
    }

    delete m.uploadId;
    await repo.saveMedia(batch.id, batch.media, 'ready', lease);
    return detail(user, await repo.get(batch.id), repo);
  } finally {
    await repo.releaseMedia(batch.id, lease);
  }
}

export async function getBulkPosts(r: Request) {
  const user = await signedIn(r);
  const repo = repository(user);
  const id = new URL(r.url).searchParams.get('id');
  if (id) return json(await detail(user, await owned(repo, id), repo));
  const rows = await repo.list();
  const batches = [];
  for (const row of rows) {
    try {
      const d = await detail(user, row, repo);
      batches.push({
        id: d.id,
        created: d.created,
        status: d.status,
        kind: d.payload.kind,
        text: d.payload.text.slice(0, 160),
        summary: d.summary,
      });
    } catch (error) {
      if (!(error instanceof HubError && error.status === 403)) throw error;
    }
  }
  return json({ batches });
}

export async function postBulkPosts(r: Request) {
  const user = await signedIn(r);
  if (!isTrustedOrigin(r)) throw new HubError('Yêu cầu không hợp lệ.', 403);
  const repo = repository(user);
  const type = r.headers.get('content-type') || '';
  const params = new URL(r.url).searchParams;
  if (type.startsWith('multipart/form-data')) {
    return uploadPhotos(r, user, await owned(repo, params.get('id')), repo);
  }
  if (type.startsWith('application/octet-stream')) {
    return uploadVideoPart(r, user, await owned(repo, params.get('id')), repo);
  }

  let input: Row;
  try {
    input = JSON.parse(new TextDecoder().decode(await limitedBody(r, 120000)));
  } catch (error) {
    if (error instanceof HubError) throw error;
    throw new HubError('Nội dung yêu cầu chưa hợp lệ.');
  }
  if (
    !input ||
    ![
      'create',
      'step',
      'retry',
      'complete-video',
      'presign-photos',
      'commit-photos',
      'presign-video-part',
      'record-video-part',
    ].includes(input.action)
  ) {
    throw new HubError('Tác vụ đăng nhiều Page chưa hợp lệ.');
  }

  if (input.action === 'create') {
    const id = uploadId(input.id);
    const { pageIds, payload } = batchInput(input);
    const hash = await digest(JSON.stringify({ pageIds, payload }));
    const existing = await repo.get(id);
    if (existing) {
      if (existing.request_hash !== hash) {
        throw new HubError('Mã đợt đăng đã dùng cho nội dung khác.', 409);
      }
      return json(await detail(user, existing, repo));
    }
    const targets = [];
    for (const pageId of pageIds) {
      await authorizedPage(user, pageId, 'publish', false);
      const p = await database()
        .prepare('SELECT id,name FROM pages WHERE id=?')
        .bind(pageId)
        .first();
      targets.push(p);
    }
    await cleanupExpired(user);
    const count = await database()
      .prepare(
        "SELECT count(*) AS n FROM bulk_posts WHERE user_id=? AND status NOT IN ('completed','expired')"
      )
      .bind(user.id)
      .first<{ n: number }>();
    if ((count?.n || 0) >= 20) {
      throw new HubError(
        'Đang có 20 đợt chưa hoàn tất. Tiếp tục đợt hiện có trước khi tạo thêm.',
        409
      );
    }
    const media = payload.files.map((f: Row, i: number) => ({
      ...f,
      key: `bulk/${user.id}/${id}/${i}-${crypto.randomUUID()}`,
    }));
    return json(
      await detail(
        user,
        await repo.create(id, hash, payload, targets, media, Date.now() + BULK_TTL),
        repo
      )
    );
  }

  const batch = await owned(repo, input.id);
  await detail(user, batch, repo);
  if (input.action === 'presign-photos') return presignPhotos(user, batch, repo);
  if (input.action === 'commit-photos') return commitPhotos(user, batch, repo);
  if (input.action === 'presign-video-part') {
    return presignVideoPart(user, batch, repo, input.part);
  }
  if (input.action === 'record-video-part') {
    return recordVideoPart(user, batch, repo, input.part, input.hash);
  }
  if (input.action === 'complete-video') {
    return json(await completeVideo(user, batch, repo));
  }

  const target = await repo.target(batch.id, uploadId(input.targetId));
  if (!target) throw new HubError('Page không thuộc đợt đăng này.', 404);
  if (input.action === 'retry') {
    await authorizedPage(user, target.page_id, 'publish', false);
    if (batch.status !== 'ready' || batch.expires < Date.now()) {
      throw new HubError(
        'Đợt không còn tệp tạm sẵn sàng. Tạo đợt mới nếu cần.',
        409
      );
    }
    await repo.retry(target.id);
    return json(await detail(user, await repo.get(batch.id), repo));
  }

  let context;
  try {
    context = await authorizedPage(user, target.page_id, 'publish');
  } catch (error) {
    if (['pending', 'uploading'].includes(target.status) && error instanceof HubError) {
      await repo.finishTarget(target.id, 'failed', null, error.message);
    }
    throw error;
  }

  const actions = pageActionRepository(database(), user, target.page_id, auditStatement);
  const videos = videoRepository(
    database(),
    secretKey(),
    user,
    target.page_id,
    auditStatement
  );
  const result = await runBulkTarget(batch, target, context, repo, {
    actions,
    videos,
    photos: async (media: Row[]) => {
      const files = [];
      for (const m of media) {
        const object = await bucket().get(m.key);
        if (!object) throw new HubError('Ảnh tạm không còn. Tạo đợt đăng mới.', 409);
        files.push(new File([await object.arrayBuffer()], m.name, { type: m.type }));
      }
      return files;
    },
    range: async (m: Row, offset: number, length: number) => {
      const object = await bucket().get(m.key, { range: { offset, length } });
      if (!object) throw new HubError('Video tạm không còn. Tạo đợt đăng mới.', 409);
      const bytes = await object.arrayBuffer();
      if (bytes.byteLength !== length) {
        throw new HubError('Chưa đọc đủ phần video tạm.', 503, 'upload_failed');
      }
      return bytes;
    },
  });
  const targets = await repo.targets(batch.id);
  if (targets.every((t: Row) => t.status === 'succeeded')) {
    await repo.complete(batch.id);
    await removeMedia(batch.media);
  }
  return json({ target: result });
}

export { pageToolsError as bulkError };
