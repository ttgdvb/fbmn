import { COLLECTIONS } from './firebase/collections.mjs';
import { HubError, metaRequest } from './meta.mjs';
import { cursorParams, pageCursor } from './social-api.mjs';
import { conversationRecipient } from './social-policy.mjs';

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

export async function readPageUnread(context, read = metaRequest) {
  // Sum complete Messenger conversation counters. Page-level counters can
  // differ in meaning and must not be mixed with per-conversation messages.
  // Never present truncated pagination or an absent field as an exact zero.
  let after = '';
  let total = 0;
  const cursors = new Set();
  const ids = new Set();
  for (let n = 0; n < 5; n++) {
    const params = cursorParams(after, 'id,unread_count,participants{id}', 100);
    params.set('platform', 'messenger');
    const result = await read(
      context.version,
      `${context.pageId}/conversations?${params}`,
      context.token
    );
    if (!Array.isArray(result.data)) {
      throw new HubError('Chưa đọc được số tin chưa đọc.', 502);
    }
    for (const item of result.data) {
      conversationRecipient(item, context.pageId);
      if (typeof item.id !== 'string' || count(item.unread_count) === null) {
        throw new HubError('Facebook chưa cung cấp số chưa đọc đầy đủ.', 502);
      }
      if (!ids.has(item.id)) {
        ids.add(item.id);
        total += item.unread_count;
      }
    }
    if (!result.paging?.next) return total;
    const next = pageCursor(result);
    if (!next || cursors.has(next)) {
      throw new HubError('Chưa tải đủ số tin chưa đọc.', 502);
    }
    cursors.add(next);
    after = next;
  }
  throw new HubError(
    'Hộp thư lớn; chưa xác nhận được tổng số chưa đọc. Xem trên Facebook.',
    502
  );
}

export function unreadRepository(db) {
  return {
    async get(pageId) {
      const snap = await db.collection(COLLECTIONS.pageUnreadCounts).doc(pageId).get();
      if (!snap.exists) return null;
      const row = snap.data();
      return {
        count: row.count ?? null,
        checked: Number(row.checked || 0),
        revision: Number(row.revision || 0),
        error: row.error ?? null,
      };
    },

    async claim(pageId, revision, now) {
      const lease = crypto.randomUUID();
      const ref = db.collection(COLLECTIONS.pageUnreadCounts).doc(pageId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          tx.create(ref, {
            page_id: pageId,
            count: null,
            checked: 0,
            revision: 0,
            error: null,
            lease,
            lock_until: now + 120000,
          });
          return lease;
        }
        const row = snap.data();
        const lockUntil = Number(row.lock_until || 0);
        const checked = Number(row.checked || 0);
        const curRevision = Number(row.revision || 0);
        if (lockUntil < now && (checked < now - 30000 || curRevision !== revision)) {
          tx.update(ref, {
            lease,
            lock_until: now + 120000,
          });
          return lease;
        }
        return null;
      });
    },

    async save(pageId, lease, revision, value, error, now) {
      const ref = db.collection(COLLECTIONS.pageUnreadCounts).doc(pageId);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().lease !== lease) return;
        tx.update(ref, {
          count: value,
          checked: now,
          revision,
          error,
          lease: null,
          lock_until: 0,
        });
      });
    },
  };
}

export async function cachedUnread(pageId, revision, repository, load, now = Date.now()) {
  const view = (row) => ({
    pageId,
    count:
      row && !row.error && row.revision === revision && row.checked > now - 30000
        ? count(row.count)
        : null,
    checked: row?.checked || 0,
    error: row?.error || null,
  });
  const old = await repository.get(pageId);
  if (old && old.checked > now - 30000 && old.revision === revision) return view(old);
  const lease = await repository.claim(pageId, revision, now);
  if (!lease) return view(await repository.get(pageId));
  try {
    const value = await load();
    if (count(value) === null) throw new Error('Invalid counter');
    await repository.save(pageId, lease, revision, value, null, Date.now());
  } catch (error) {
    await repository.save(
      pageId,
      lease,
      revision,
      null,
      error instanceof HubError ? error.message : 'Chưa cập nhật được số chưa đọc.',
      Date.now()
    );
  }
  return view(await repository.get(pageId));
}

export function unreadSummary(rows) {
  const known = rows.filter((row) => count(row.count) !== null);
  return {
    total: known.reduce((n, row) => n + row.count, 0),
    complete: known.length === rows.length,
    knownPages: known.length,
    totalPages: rows.length,
  };
}
