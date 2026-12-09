import { FieldPath } from 'firebase-admin/firestore';
import { database, signedIn, config, secretKey } from './core';
import { COLLECTIONS } from './firebase/collections.mjs';
import { decrypt } from './security.mjs';
import { socialCapabilities } from './social-policy.mjs';
import {
  cachedUnread,
  readPageUnread,
  unreadRepository,
  unreadSummary,
} from './unread-service.mjs';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function getInboxUnread(r: Request) {
  const user = await signedIn(r);
  const db = database();
  const cursor = new URL(r.url).searchParams.get('after') || '';
  if (cursor && !/^\d{1,100}$/.test(cursor)) {
    return Response.json({ error: 'Con trỏ Page chưa hợp lệ.' }, { status: 400 });
  }

  let pageRows: Row[] = [];
  let hasMore = false;

  if (user.owner) {
    let query = db
      .collection(COLLECTIONS.pages)
      .orderBy(FieldPath.documentId());
    if (cursor) {
      query = query.startAfter(cursor);
    }
    const snap = await query.limit(51).get();
    hasMore = snap.docs.length > 50;
    pageRows = snap.docs.slice(0, 50).map((d) => ({ id: d.id, ...(d.data() as Row) }));
  } else {
    let accessQuery = db
      .collection(COLLECTIONS.pageAccess)
      .where('user_id', '==', user.id)
      .where('can_message', '==', 1)
      .orderBy('page_id');
    if (cursor) {
      accessQuery = accessQuery.startAfter(cursor);
    }
    const accessSnap = await accessQuery.limit(51).get();
    hasMore = accessSnap.docs.length > 50;
    const grants = accessSnap.docs.slice(0, 50).map((d) => d.data() as Row);
    if (grants.length) {
      const pageSnaps = await db.getAll(
        ...grants.map((g) => db.collection(COLLECTIONS.pages).doc(String(g.page_id)))
      );
      pageRows = pageSnaps
        .filter((s) => s.exists)
        .map((s) => ({ id: s.id, ...(s.data() as Row) }));
    }
  }

  const connIds = [...new Set(pageRows.map((p) => p.connection_id).filter(Boolean))];
  const [connSnaps, signalSnaps] = await Promise.all([
    connIds.length
      ? db.getAll(...connIds.map((id) => db.collection(COLLECTIONS.connections).doc(id)))
      : Promise.resolve([]),
    pageRows.length
      ? db.getAll(...pageRows.map((p) => db.collection(COLLECTIONS.pageSignals).doc(p.id)))
      : Promise.resolve([]),
  ]);

  const connMap = new Map(
    connSnaps.filter((s) => s.exists).map((s) => [s.id, s.data() as Row])
  );
  const sigMap = new Map(
    signalSnaps.filter((s) => s.exists).map((s) => [s.id, s.data() as Row])
  );

  const list: Row[] = pageRows.map((p) => {
    const conn = connMap.get(p.connection_id);
    const sig = sigMap.get(p.id);
    return {
      ...p,
      scopes: conn?.scopes ?? '[]',
      connection_status: conn?.status ?? 'disconnected',
      revision: Number(sig?.revision || 0),
    };
  });

  const counts: Row[] = [];
  const repo = unreadRepository(db);
  let position = 0;
  let provider: ReturnType<typeof config> | null = null;

  async function worker() {
    while (position < list.length) {
      const page = list[position++];
      const ready = socialCapabilities(page).messaging;
      if (!ready.ready) {
        counts.push({ pageId: page.id, count: null, checked: 0, error: ready.reason });
        continue;
      }
      // Version the revision so pre-upgrade Page counters cannot remain fresh.
      counts.push(
        await cachedUnread(page.id, page.revision * 2 + 1, repo, async () => {
          provider ||= config();
          const c = await provider;
          return readPageUnread({
            pageId: page.id,
            version: c.graphVersion,
            token: await decrypt(page.token, secretKey()),
          });
        })
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, list.length) }, () => worker()));
  counts.sort((a, b) => a.pageId.localeCompare(b.pageId));

  return Response.json(
    {
      pages: counts,
      ...unreadSummary(counts),
      after: hasMore && list.length ? list[list.length - 1].id : null,
    },
    {
      headers: {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      },
    }
  );
}
