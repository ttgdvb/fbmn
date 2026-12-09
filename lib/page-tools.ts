import { database, isTrustedOrigin, signedIn, config, secretKey } from './core';
import { COLLECTIONS, pageAccessDocId } from './firebase/collections.mjs';
import { getMediaStorage } from './firebase/storage';
import { signStagingClaim, verifyStagingClaim } from './firebase/bootstrap';
import { decrypt } from './security.mjs';
import { HubError } from './meta.mjs';
import { socialCapabilities, assertPagePermission } from './social-policy.mjs';
import { readPosts, readConversations, readConversation } from './social-api.mjs';
import { MAX_PHOTOS, MAX_PHOTO_TOTAL } from './social-media.mjs';
import { runOutbound } from './outbound-service.mjs';
import { runPostMutation } from './post-mutations.mjs';
import { pageActionRepository } from './page-actions.mjs';
import {
  draftMedia,
  listDrafts,
  saveDraft,
  finishDraft,
  claimDraft,
  releaseDraft,
  markDraftDeleted,
} from './post-drafts';
import { webhookStatus, activateWebhook } from './messenger-webhook';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type StagedItem = { key: string; name: string; type: string; size: number; claim: string };

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });

function cleanFileName(name: unknown): string {
  return String(name || 'tep')
    .replace(/[\r\n\x00-\x1f/\\]/g, '_')
    .slice(0, 180);
}

function allowedMessageMime(name: string, type: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'png' && type === 'image/png') return 'image/png';
  if ((ext === 'jpg' || ext === 'jpeg') && type === 'image/jpeg') return 'image/jpeg';
  if (ext === 'pdf') return type || 'application/pdf';
  if (ext === 'docx') {
    return type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (ext === 'xlsx') {
    return type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (ext === 'txt') return type || 'text/plain';
  throw new HubError('Chọn JPG, PNG, PDF, DOCX, XLSX hoặc TXT có định dạng hợp lệ.');
}

export async function authorizedPage(
  user: Row,
  id: unknown,
  permission: 'publish' | 'message',
  requireReady = true
) {
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new HubError('Chọn Page hợp lệ.');
  const db = database();
  const [pageSnap, accessSnap] = await Promise.all([
    db.collection(COLLECTIONS.pages).doc(id).get(),
    user.owner
      ? Promise.resolve(null)
      : db.collection(COLLECTIONS.pageAccess).doc(pageAccessDocId(user.id, id)).get(),
  ]);

  let page: Row | null = null;
  if (pageSnap.exists) {
    const p = pageSnap.data() as Row;
    const connSnap = p.connection_id
      ? await db.collection(COLLECTIONS.connections).doc(String(p.connection_id)).get()
      : null;
    const conn = connSnap?.exists ? (connSnap.data() as Row) : null;
    const grant = accessSnap?.exists ? (accessSnap.data() as Row) : null;
    page = {
      id: pageSnap.id,
      name: p.name,
      status: p.status,
      tasks: p.tasks,
      token: p.token,
      scopes: conn?.scopes ?? '[]',
      connection_status: conn?.status ?? 'disconnected',
      access_user_id: grant?.user_id ?? null,
      role: grant?.role ?? null,
      can_publish: grant?.can_publish ?? 0,
      can_message: grant?.can_message ?? 0,
    };
  }

  assertPagePermission(user, page, permission);
  if (!requireReady) return { pageId: id, userId: user.id, version: '', token: '' };
  const availability =
    socialCapabilities(page)[permission === 'publish' ? 'publish' : 'messaging'];
  if (!availability.ready) throw new HubError(availability.reason, 409, 'not_ready');
  const provider = await config();
  return {
    pageId: id,
    userId: user.id,
    version: provider.graphVersion,
    token: await decrypt(page!.token, secretKey()),
  };
}

export async function getPageTools(r: Request) {
  const user = await signedIn(r);
  const params = new URL(r.url).searchParams;
  const view = params.get('view');
  if (
    ![
      'posts',
      'conversations',
      'messages',
      'drafts',
      'draft-media',
      'signals',
    ].includes(view || '')
  ) {
    throw new HubError('Màn hình chưa hợp lệ.');
  }
  const local = ['drafts', 'draft-media', 'signals'].includes(view!);
  const context = await authorizedPage(
    user,
    params.get('pageId'),
    ['posts', 'drafts', 'draft-media'].includes(view!) ? 'publish' : 'message',
    !local
  );
  if (view === 'drafts') return json(await listDrafts(context.pageId));
  if (view === 'draft-media') return draftMedia(context.pageId, params);
  if (view === 'signals') return json(await webhookStatus(context.pageId));
  const after = params.get('after') || '';
  if (view === 'posts') return json(await readPosts(context, after));
  if (view === 'conversations') return json(await readConversations(context, after));
  const { person, ...thread } = await readConversation(
    context,
    params.get('conversationId'),
    after
  );
  return json({ ...thread, name: person.name });
}

export async function limitedBody(r: Request, limit: number) {
  if (Number(r.headers.get('content-length') || 0) > limit) {
    throw new HubError('Yêu cầu quá lớn.', 413);
  }
  const reader = r.body?.getReader();
  if (!reader) throw new HubError('Chưa có nội dung.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new HubError('Yêu cầu quá lớn.', 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, position);
    position += chunk.length;
  }
  return bytes;
}

async function presignPageMedia(user: Row, input: Row) {
  const scope = input.scope;
  if (!['draft', 'publish', 'message'].includes(scope)) {
    throw new HubError('Phạm vi tải tệp chưa hợp lệ.');
  }
  const context = await authorizedPage(
    user,
    input.pageId,
    scope === 'message' ? 'message' : 'publish',
    scope !== 'draft'
  );
  const storage = getMediaStorage();
  if (!storage.supportsDirectUpload) {
    return { directUpload: false, uploads: [] };
  }
  const files = Array.isArray(input.files) ? input.files : [];
  if (!files.length || files.length > (scope === 'message' ? 1 : MAX_PHOTOS)) {
    throw new HubError(
      scope === 'message' ? 'Chọn một ảnh hoặc tệp tối đa 8 MB.' : 'Chọn từ 1 đến 10 ảnh.'
    );
  }

  let total = 0;
  const uploads = [];
  for (const item of files) {
    if (!item || typeof item !== 'object') throw new HubError('Thông tin tệp chưa hợp lệ.');
    const name = cleanFileName((item as Row).name);
    const size = Number((item as Row).size);
    const rawType = String((item as Row).type || '');
    if (!Number.isSafeInteger(size) || size < 1 || size > 8 * 1024 * 1024) {
      throw new HubError('Mỗi tệp tối đa 8 MB.');
    }
    total += size;
    if (total > MAX_PHOTO_TOTAL) {
      throw new HubError('Tổng dung lượng ảnh tối đa 24 MB.');
    }
    let contentType: string;
    if (scope === 'message') {
      contentType = allowedMessageMime(name, rawType);
    } else {
      if (!['image/jpeg', 'image/png'].includes(rawType)) {
        throw new HubError('Chỉ hỗ trợ ảnh JPG hoặc PNG.');
      }
      contentType = rawType;
    }

    const key = `staging/${user.id}/${context.pageId}/${crypto.randomUUID()}`;
    const url = await storage.presignPut(key, {
      contentType,
      contentLength: size,
      expiresInSeconds: 300,
    });
    if (!url) return { directUpload: false, uploads: [] };

    const claim = signStagingClaim([
      'page-media',
      String(user.id),
      context.pageId,
      key,
      String(size),
      contentType,
    ]);
    uploads.push({ key, name, type: contentType, size, url, claim });
  }
  return { directUpload: true, uploads };
}

async function resolveStagedFile(
  userId: string,
  pageId: string,
  raw: unknown,
  stagedKeys: string[]
): Promise<File> {
  if (!raw || typeof raw !== 'object') throw new HubError('Thông tin tệp tải sẵn chưa hợp lệ.');
  const item = raw as StagedItem;
  const prefix = `staging/${userId}/${pageId}/`;
  const size = Number(item.size);
  const type = String(item.type || 'application/octet-stream');
  const name = cleanFileName(item.name);
  if (
    typeof item.key !== 'string' ||
    !item.key.startsWith(prefix) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 8 * 1024 * 1024 ||
    !verifyStagingClaim(
      ['page-media', userId, pageId, item.key, String(size), type],
      item.claim
    )
  ) {
    throw new HubError('Xác thực tệp tạm chưa hợp lệ. Vui lòng chọn lại tệp.', 403);
  }
  const storage = getMediaStorage();
  const object = await storage.get(item.key);
  if (!object || object.size !== size) {
    throw new HubError(
      'Tệp vừa tải chưa sẵn sàng trong kho lưu trữ. Vui lòng thử lại.',
      409
    );
  }
  stagedKeys.push(item.key);
  return new File([await object.arrayBuffer()], name, { type });
}

export async function postPageTools(r: Request) {
  const user = await signedIn(r);
  if (!isTrustedOrigin(r)) throw new HubError('Yêu cầu không hợp lệ.', 403);
  const multipart = r.headers.get('content-type')?.startsWith('multipart/form-data');
  const bytes = await limitedBody(r, multipart ? 26 * 1024 * 1024 : 100000);
  let input: Row;
  try {
    if (multipart) {
      const form = await new Response(bytes, {
        headers: { 'content-type': r.headers.get('content-type')! },
      }).formData();
      input = Object.fromEntries(form);
      input.photos = form.getAll('photos');
    } else {
      input = JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch (e) {
    if (e instanceof HubError) throw e;
    throw new HubError('Nội dung yêu cầu chưa hợp lệ.');
  }
  if (
    !input ||
    ![
      'presign-upload',
      'publish',
      'message',
      'save-draft',
      'activate-webhook',
      'edit-post',
      'delete-post',
    ].includes(input.action)
  ) {
    throw new HubError('Tác vụ chưa hợp lệ.');
  }
  if (input.action === 'presign-upload') {
    return json(await presignPageMedia(user, input));
  }

  const permission = ['publish', 'save-draft', 'edit-post', 'delete-post'].includes(
    input.action
  )
    ? 'publish'
    : 'message';
  if (input.action === 'activate-webhook' && !user.owner) {
    throw new HubError('Chỉ admin được bật webhook.', 403);
  }
  const context = await authorizedPage(
    user,
    input.pageId,
    permission,
    input.action !== 'save-draft'
  );

  const stagedKeys: string[] = [];
  try {
    if (!multipart && Array.isArray(input.stagedPhotos) && input.stagedPhotos.length) {
      if (input.stagedPhotos.length > MAX_PHOTOS) {
        throw new HubError('Tối đa 10 ảnh, tổng dung lượng 24 MB.');
      }
      const files: File[] = [];
      for (const item of input.stagedPhotos) {
        files.push(await resolveStagedFile(String(user.id), context.pageId, item, stagedKeys));
      }
      input.photos = files;
    }
    if (!multipart && input.stagedAttachment) {
      input.attachment = await resolveStagedFile(
        String(user.id),
        context.pageId,
        input.stagedAttachment,
        stagedKeys
      );
    }

    if (input.action === 'save-draft') return json(await saveDraft(context, input));
    if (input.action === 'activate-webhook') {
      return json(await activateWebhook(context, new URL(r.url).origin));
    }

    const repository = pageActionRepository(database(), user, context.pageId);
    if (['edit-post', 'delete-post'].includes(input.action)) {
      const result = await runPostMutation(context, input, repository);
      if (input.action === 'delete-post') {
        try {
          await markDraftDeleted(context.pageId, result.postId);
        } catch {
          return json({ ...result, draftSync: false });
        }
      }
      return json(result);
    }

    const hasDraft = input.action === 'publish' && !!input.draftId;
    let claimed = false;
    if (hasDraft && !(await repository.find(input.requestId))) {
      await claimDraft(context.pageId, input);
      claimed = true;
    }
    let result;
    try {
      result = await runOutbound(context, input, repository);
    } catch (error) {
      if (claimed && error instanceof HubError && error.kind !== 'delivery_unknown') {
        try {
          await releaseDraft(context.pageId, input);
        } catch {
          console.error('draft_release_failed');
        }
      }
      throw error;
    }
    if (input.action === 'publish') {
      try {
        await finishDraft(context.pageId, input, result);
      } catch {
        console.error('draft_status_update_failed');
        return json({ ...result, draftSync: false });
      }
    }
    return json(result);
  } finally {
    if (stagedKeys.length) {
      try {
        await getMediaStorage().delete(stagedKeys);
      } catch {
        /* Temporary staging objects can be cleaned up asynchronously. */
      }
    }
  }
}

export function pageToolsError(error: unknown) {
  return error instanceof HubError
    ? json(
        {
          error: error.message,
          code: error.kind,
          uncertain: error.kind === 'delivery_unknown',
        },
        error.status
      )
    : json(
        { error: 'Chưa xử lý được yêu cầu. Vui lòng thử tải lại.', code: 'server' },
        500
      );
}
