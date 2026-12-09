import { database, isTrustedOrigin, secretKey, signedIn } from './core';
import { getStorage } from './platform/storage';
import { signStagingClaim, verifyStagingClaim } from './platform/bootstrap';
import { authorizedPage, limitedBody, pageToolsError } from './page-tools';
import { videoRepository } from './video-repository.mjs';
import { HubError, metaRequest } from './meta.mjs';
import { auditStatement } from './accounts';
import { startVideo, transferVideo, finishVideo } from './video-service.mjs';
import {
  MAX_VIDEO_CHUNK,
  uploadId,
  videoProjection,
  videoSignature,
} from './video-policy.mjs';
import { blobHash } from './social-media.mjs';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const STAGE_S3_PART = 8 * 1024 * 1024;
const STAGE_ROUTE_PART = 3 * 1024 * 1024;
const DIRECT_CHUNK_SAFE = Math.floor(3.5 * 1024 * 1024);

const json = (data: unknown) =>
  Response.json(data, {
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });

function stagingKeyFor(userId: string, pageId: string, id: string): string {
  return `video-staging/${userId}/${pageId}/${id}`;
}

async function cleanupStaging(userId: string, pageId: string, id: string) {
  try {
    await getStorage().delete(stagingKeyFor(userId, pageId, id));
  } catch {
    /* Temporary video staging object may already be removed. */
  }
}

async function attachStaging(
  userId: string,
  pageId: string,
  row: Row,
  projection: Row
) {
  if (projection.state !== 'uploading') return projection;
  const storage = getStorage();
  const key = stagingKeyFor(userId, pageId, projection.id);

  if (storage.supportsDirectUpload) {
    if (row.fileSize <= STAGE_S3_PART) {
      const token = signStagingClaim([
        'video-stage',
        userId,
        pageId,
        projection.id,
        key,
        'put',
        String(row.fileSize),
      ]);
      return {
        ...projection,
        staging: {
          mode: 'presigned-put',
          partSize: row.fileSize,
          token,
        },
      };
    }
    const session = await storage.createMultipartUpload(key, {
      httpMetadata: { contentType: row.payload.type },
      customMetadata: { videoId: projection.id },
    });
    const token = signStagingClaim([
      'video-stage',
      userId,
      pageId,
      projection.id,
      key,
      session.uploadId,
      String(row.fileSize),
    ]);
    return {
      ...projection,
      staging: {
        mode: 'presigned-multipart',
        partSize: STAGE_S3_PART,
        uploadId: session.uploadId,
        token,
      },
    };
  }

  if (row.endOffset - row.startOffset > DIRECT_CHUNK_SAFE) {
    const session = await storage.createMultipartUpload(key, {
      httpMetadata: { contentType: row.payload.type },
    });
    const token = signStagingClaim([
      'video-stage',
      userId,
      pageId,
      projection.id,
      key,
      session.uploadId,
      String(row.fileSize),
    ]);
    return {
      ...projection,
      staging: {
        mode: 'route-multipart',
        partSize: STAGE_ROUTE_PART,
        uploadId: session.uploadId,
        token,
      },
    };
  }

  return projection;
}

export async function getVideoUploads(r: Request) {
  const user = await signedIn(r);
  const params = new URL(r.url).searchParams;
  const id = params.get('id');
  const context = await authorizedPage(user, params.get('pageId'), 'publish', !!id);
  const repo = videoRepository(database(), secretKey(), user, context.pageId, auditStatement);
  if (!id) return json({ uploads: (await repo.list()).map(videoProjection) });
  const row = await repo.get(uploadId(id));
  if (!row) {
    throw new HubError(
      'Không có lượt tải video này trên tài khoản và Page đang chọn.',
      404
    );
  }
  if (row.videoId && ['submitted', 'ready', 'scheduled'].includes(row.state)) {
    const info = await metaRequest(
      context.version,
      `${row.videoId}?fields=id,status`,
      context.token
    );
    const status = info.status?.video_status;
    if (status === 'error') {
      await repo.update(row.id, { state: 'failed' });
      row.state = 'failed';
    } else if (status === 'ready' && row.state === 'submitted') {
      await repo.update(row.id, { state: 'ready' });
      row.state = 'ready';
    }
  }
  return json(videoProjection(row));
}

export async function postVideoUploads(r: Request) {
  const user = await signedIn(r);
  if (!isTrustedOrigin(r)) throw new HubError('Yêu cầu không hợp lệ.', 403);
  const userId = String(user.id);
  const params = new URL(r.url).searchParams;

  if (r.headers.get('content-type')?.startsWith('application/octet-stream')) {
    const context = await authorizedPage(user, params.get('pageId'), 'publish');
    const repo = videoRepository(database(), secretKey(), user, context.pageId, auditStatement);
    const row = await repo.get(uploadId(params.get('id')));
    if (!row) {
      throw new HubError(
        'Không có lượt tải video này trên tài khoản và Page đang chọn.',
        404
      );
    }

    const stagePart = params.get('stagePart');
    if (stagePart !== null) {
      const partNumber = Number(stagePart);
      const stageUploadId = r.headers.get('x-stage-upload-id') || '';
      const token = r.headers.get('x-stage-token') || '';
      const key = stagingKeyFor(userId, context.pageId, row.id);
      if (
        !stageUploadId ||
        !verifyStagingClaim(
          ['video-stage', userId, context.pageId, row.id, key, stageUploadId, String(row.fileSize)],
          token
        )
      ) {
        throw new HubError('Phiên tải video tạm chưa hợp lệ.', 403);
      }
      if (row.state !== 'uploading') {
        throw new HubError('Lượt tải video không ở trạng thái nhận tệp.', 409, 'upload_failed');
      }
      const expected = Math.min(
        STAGE_ROUTE_PART,
        row.fileSize - (partNumber - 1) * STAGE_ROUTE_PART
      );
      if (!Number.isInteger(partNumber) || partNumber < 1 || expected <= 0 || expected > STAGE_ROUTE_PART) {
        throw new HubError('Phần video tạm chưa hợp lệ.', 409, 'upload_failed');
      }
      const bytes = await limitedBody(r, expected);
      if (bytes.byteLength !== expected) {
        throw new HubError('Phần video tạm chưa tải đủ.', 409, 'upload_failed');
      }
      await getStorage().resumeMultipartUpload(key, stageUploadId).uploadPart(partNumber, bytes);
      return json({ ok: true, partNumber, size: bytes.byteLength });
    }

    const offset = Number(r.headers.get('x-video-offset'));
    if (
      !r.headers.has('x-video-offset') ||
      !Number.isSafeInteger(offset) ||
      offset !== row.startOffset ||
      row.state !== 'uploading'
    ) {
      throw new HubError('Vị trí tải video chưa hợp lệ.', 409, 'upload_failed');
    }
    const expected = row.endOffset - row.startOffset;
    if (expected <= 0 || expected > MAX_VIDEO_CHUNK) {
      throw new HubError('Không có phần video phù hợp để tải.', 409, 'upload_failed');
    }
    const bytes = await limitedBody(r, expected);
    return json(await transferVideo(context, row, offset, bytes, repo));
  }

  let input: Row;
  try {
    input = JSON.parse(new TextDecoder().decode(await limitedBody(r, 100000)));
  } catch (e) {
    if (e instanceof HubError) throw e;
    throw new HubError('Nội dung yêu cầu chưa hợp lệ.');
  }
  if (
    !input ||
    ![
      'start',
      'presign-put',
      'presign-part',
      'complete-staging',
      'transfer-staged',
      'finish',
    ].includes(input.action)
  ) {
    throw new HubError('Tác vụ video chưa hợp lệ.');
  }

  const context = await authorizedPage(user, input.pageId, 'publish');
  const repo = videoRepository(database(), secretKey(), user, context.pageId, auditStatement);

  if (input.action === 'start') {
    const projection = await startVideo(context, input, repo);
    const row = await repo.get(projection.id);
    return json(row ? await attachStaging(userId, context.pageId, row, projection) : projection);
  }

  const row = await repo.get(uploadId(input.id));
  if (!row) {
    throw new HubError(
      'Không có lượt tải video này trên tài khoản và Page đang chọn.',
      404
    );
  }

  const storage = getStorage();
  const key = stagingKeyFor(userId, context.pageId, row.id);

  if (input.action === 'presign-put') {
    if (row.state !== 'uploading') {
      throw new HubError('Lượt tải video không ở trạng thái nhận tệp.', 409, 'upload_failed');
    }
    if (
      !verifyStagingClaim(
        ['video-stage', userId, context.pageId, row.id, key, 'put', String(row.fileSize)],
        input.token
      )
    ) {
      throw new HubError('Xác thực phiên tải video chưa hợp lệ.', 403);
    }
    const url = await storage.presignPut(key, {
      contentType: row.payload.type,
      contentLength: row.fileSize,
      expiresInSeconds: 600,
    });
    if (!url) throw new HubError('Kho lưu trữ không hỗ trợ tải trực tiếp.', 409);
    return json({ url, contentType: row.payload.type });
  }

  if (input.action === 'presign-part') {
    if (row.state !== 'uploading') {
      throw new HubError('Lượt tải video không ở trạng thái nhận tệp.', 409, 'upload_failed');
    }
    const stageUploadId = String(input.uploadId || '');
    if (
      !stageUploadId ||
      !verifyStagingClaim(
        ['video-stage', userId, context.pageId, row.id, key, stageUploadId, String(row.fileSize)],
        input.token
      )
    ) {
      throw new HubError('Xác thực phần video chưa hợp lệ.', 403);
    }
    const partNumber = Number(input.part);
    const expected = Math.min(
      STAGE_S3_PART,
      row.fileSize - (partNumber - 1) * STAGE_S3_PART
    );
    if (!Number.isInteger(partNumber) || partNumber < 1 || expected <= 0) {
      throw new HubError('Số thứ tự phần video chưa hợp lệ.', 409);
    }
    const url = await storage.presignUploadPart(key, stageUploadId, partNumber, {
      contentLength: expected,
      expiresInSeconds: 600,
    });
    if (!url) throw new HubError('Kho lưu trữ không hỗ trợ tải trực tiếp.', 409);
    return json({ url, partNumber, expected });
  }

  if (input.action === 'complete-staging') {
    if (row.state !== 'uploading') {
      throw new HubError('Lượt tải video không ở trạng thái nhận tệp.', 409, 'upload_failed');
    }
    if (input.uploadId) {
      const stageUploadId = String(input.uploadId);
      if (
        !verifyStagingClaim(
          ['video-stage', userId, context.pageId, row.id, key, stageUploadId, String(row.fileSize)],
          input.token
        )
      ) {
        throw new HubError('Xác thực phiên tải video chưa hợp lệ.', 403);
      }
      const partSize = storage.supportsDirectUpload ? STAGE_S3_PART : STAGE_ROUTE_PART;
      const expectedParts = Math.ceil(row.fileSize / partSize);
      const parts = await storage.listParts(key, stageUploadId);
      if (parts.length !== expectedParts) {
        throw new HubError('Video tạm chưa tải đủ các phần.', 409, 'upload_failed');
      }
      let total = 0;
      for (let i = 0; i < expectedParts; i++) {
        const partNumber = i + 1;
        const expected = Math.min(partSize, row.fileSize - i * partSize);
        if (parts[i].partNumber !== partNumber || parts[i].size !== expected) {
          throw new HubError('Dung lượng phần video tạm không khớp.', 409, 'upload_failed');
        }
        total += parts[i].size;
      }
      if (total !== row.fileSize) {
        throw new HubError('Tổng dung lượng video tạm không khớp.', 409, 'upload_failed');
      }
      await storage
        .resumeMultipartUpload(key, stageUploadId)
        .complete(parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));
    } else if (
      !verifyStagingClaim(
        ['video-stage', userId, context.pageId, row.id, key, 'put', String(row.fileSize)],
        input.token
      )
    ) {
      throw new HubError('Xác thực tệp video tạm chưa hợp lệ.', 403);
    }

    const head = await storage.head(key);
    if (!head || head.size !== row.fileSize) {
      throw new HubError('Chưa xác nhận đủ tệp video tạm trong kho lưu trữ.', 409, 'upload_failed');
    }
    const sampleLength = Math.min(65536, row.fileSize);
    const sampleObj = await storage.get(key, { range: { offset: 0, length: sampleLength } });
    if (!sampleObj) {
      throw new HubError('Không đọc được phần đầu video tạm.', 409, 'upload_failed');
    }
    const sampleBytes = new Uint8Array(await sampleObj.arrayBuffer());
    try {
      videoSignature(sampleBytes);
      if ((await blobHash(new Blob([sampleBytes]))) !== row.payload.fingerprint) {
        throw new HubError('Video không khớp tệp đã xác nhận. Chọn lại video gốc.', 400);
      }
    } catch (error) {
      await cleanupStaging(userId, context.pageId, row.id);
      throw error;
    }

    const readyToken = signStagingClaim([
      'video-ready',
      userId,
      context.pageId,
      row.id,
      key,
      String(row.fileSize),
    ]);
    return json({ ok: true, staged: true, size: head.size, token: readyToken });
  }

  if (input.action === 'transfer-staged') {
    if (
      !verifyStagingClaim(
        ['video-ready', userId, context.pageId, row.id, key, String(row.fileSize)],
        input.token
      )
    ) {
      throw new HubError('Xác thực video tạm chưa hợp lệ.', 403);
    }
    if (row.state !== 'uploading') {
      throw new HubError('Lượt tải video không ở trạng thái chuyển lên Meta.', 409, 'upload_failed');
    }
    const expected = row.endOffset - row.startOffset;
    if (expected <= 0 || expected > MAX_VIDEO_CHUNK) {
      throw new HubError('Không có phần video phù hợp để tải.', 409, 'upload_failed');
    }
    const obj = await storage.get(key, {
      range: { offset: row.startOffset, length: expected },
    });
    if (!obj) {
      throw new HubError('Video tạm không còn khả dụng. Tạo lượt tải mới.', 409, 'upload_failed');
    }
    const bytes = new Uint8Array(await obj.arrayBuffer());
    if (bytes.byteLength !== expected) {
      throw new HubError('Chưa đọc đủ phần video từ kho lưu trữ.', 503, 'upload_failed');
    }
    try {
      const projection = await transferVideo(context, row, row.startOffset, bytes, repo);
      if (projection.state !== 'uploading') {
        await cleanupStaging(userId, context.pageId, row.id);
      }
      return json(projection);
    } catch (error) {
      await cleanupStaging(userId, context.pageId, row.id);
      throw error;
    }
  }

  try {
    return json(await finishVideo(context, row, repo));
  } finally {
    await cleanupStaging(userId, context.pageId, row.id);
  }
}

export { pageToolsError as videoError };
