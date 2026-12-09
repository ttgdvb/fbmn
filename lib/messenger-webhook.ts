import { database, config, secretKey } from './core';
import { COLLECTIONS } from './firebase/collections.mjs';
import { digest, secureEqual } from './security.mjs';
import { HubError, metaRequest } from './meta.mjs';
import { metaWrite } from './social-api.mjs';
import { verifyWebhook, eventPages } from './webhook-policy.mjs';

const fields = ['messages', 'message_echoes', 'message_deliveries', 'message_reads'];
async function verificationToken() {
  return digest(`pagehub-webhook-v1|${secretKey()}`);
}

export async function webhookGET(r: Request) {
  const p = new URL(r.url).searchParams;
  if (
    p.get('hub.mode') !== 'subscribe' ||
    !secureEqual(p.get('hub.verify_token') || '', await verificationToken()) ||
    !/^\d{1,100}$/.test(p.get('hub.challenge') || '')
  ) {
    return new Response('Forbidden', { status: 403 });
  }
  return new Response(p.get('hub.challenge'), {
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
  });
}

export async function webhookPOST(r: Request) {
  if (Number(r.headers.get('content-length') || 0) > 512 * 1024) {
    return new Response('Too large', { status: 413 });
  }
  const reader = r.body?.getReader();
  if (!reader) return new Response('Bad request', { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 512 * 1024) {
      await reader.cancel();
      return new Response('Too large', { status: 413 });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const c = await config();
  if (!(await verifyWebhook(bytes, r.headers.get('x-hub-signature-256'), c.appSecret))) {
    return new Response('Forbidden', { status: 403 });
  }
  let ids: string[];
  try {
    ids = eventPages(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return new Response('Bad request', { status: 400 });
  }

  // Keep only a per-Page change counter, never message bodies or participant IDs.
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length) {
    const db = database();
    const receivedAt = Date.now();
    await Promise.all(
      uniqueIds.map((id) =>
        db.runTransaction(async (tx) => {
          const pageRef = db.collection(COLLECTIONS.pages).doc(id);
          const sigRef = db.collection(COLLECTIONS.pageSignals).doc(id);
          const pageSnap = await tx.get(pageRef);
          if (!pageSnap.exists) return;
          const pageData = pageSnap.data()!;
          if (pageData.status !== 'available' || !pageData.connection_id) return;

          const connRef = db
            .collection(COLLECTIONS.connections)
            .doc(String(pageData.connection_id));
          const [connSnap, sigSnap] = await Promise.all([tx.get(connRef), tx.get(sigRef)]);
          if (!connSnap.exists || connSnap.data()?.status !== 'connected') return;

          const existing = sigSnap.exists ? sigSnap.data() : null;
          tx.set(sigRef, {
            page_id: id,
            revision: Number(existing?.revision || 0) + 1,
            received: receivedAt,
            subscribed: Number(existing?.subscribed || 0),
          });
        })
      )
    );
  }

  return new Response('EVENT_RECEIVED', { headers: { 'cache-control': 'no-store' } });
}

export async function webhookStatus(pageId: string) {
  const snap = await database().collection(COLLECTIONS.pageSignals).doc(pageId).get();
  if (!snap.exists) return { revision: 0, received: 0, subscribed: 0 };
  const row = snap.data()!;
  return {
    revision: Number(row.revision || 0),
    received: Number(row.received || 0),
    subscribed: Number(row.subscribed || 0),
  };
}

export async function activateWebhook(
  context: { pageId: string; version: string; token: string },
  origin: string
) {
  const c = await config();
  const appToken = `${c.appId}|${c.appSecret}`;
  const callback = new URL('/api/facebook/webhook', origin).href;
  const existing = await metaRequest(c.graphVersion, `${c.appId}/subscriptions`, appToken);
  if (!Array.isArray(existing.data)) {
    throw new HubError('Chưa kiểm tra được cấu hình webhook Meta.', 502);
  }
  const page = existing.data.find((s: { object: string }) => s.object === 'page');
  if (page?.callback_url && page.callback_url !== callback) {
    throw new HubError(
      'Ứng dụng Meta đã có webhook Page tới địa chỉ khác. Cần kiểm tra cấu hình đó trước khi thay thế.',
      409
    );
  }
  const keep = (page?.fields || [])
    .map((f: string | { name: string }) => (typeof f === 'string' ? f : f.name))
    .filter(Boolean);
  if (!page || fields.some((f) => !keep.includes(f))) {
    const configured = await metaWrite(c.graphVersion, `${c.appId}/subscriptions`, appToken, {
      object: 'page',
      callback_url: callback,
      verify_token: await verificationToken(),
      fields: [...new Set([...keep, ...fields])].join(','),
    });
    if (!configured.success) {
      throw new HubError('Meta chưa xác nhận cấu hình webhook.', 502);
    }
  }
  const current = await metaRequest(
    context.version,
    `${context.pageId}/subscribed_apps`,
    context.token
  );
  if (!Array.isArray(current.data)) {
    throw new HubError('Chưa kiểm tra được đăng ký sự kiện Page.', 502);
  }
  const pageFields =
    current.data.find((a: { id: string }) => a.id === c.appId)?.subscribed_fields || [];
  if (fields.some((f) => !pageFields.includes(f))) {
    const subscribed = await metaWrite(
      context.version,
      `${context.pageId}/subscribed_apps`,
      context.token,
      { subscribed_fields: [...new Set([...pageFields, ...fields])] }
    );
    if (!subscribed.success) {
      throw new HubError('Meta chưa xác nhận đăng ký sự kiện cho Page.', 502);
    }
  }

  const db = database();
  await db.runTransaction(async (tx) => {
    const sigRef = db.collection(COLLECTIONS.pageSignals).doc(context.pageId);
    const snap = await tx.get(sigRef);
    const old = snap.exists ? snap.data() : null;
    tx.set(sigRef, {
      page_id: context.pageId,
      revision: Number(old?.revision || 0),
      received: Number(old?.received || 0),
      subscribed: 1,
    });
  });

  return { ok: true };
}
