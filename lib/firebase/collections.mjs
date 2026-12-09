export const COLLECTIONS = {
  workspace: 'workspace',
  users: 'users',
  usernames: 'usernames',
  sessions: 'sessions',
  attempts: 'attempts',
  settings: 'settings',
  oauth: 'oauth',
  connections: 'connections',
  fbUsers: 'fb_users',
  pages: 'pages',
  pageAccess: 'page_access',
  auditLog: 'audit_log',
  pageActions: 'page_actions',
  postDrafts: 'post_drafts',
  pageSignals: 'page_signals',
  pageUnreadCounts: 'page_unread_counts',
  videoUploads: 'video_uploads',
  bulkPosts: 'bulk_posts',
  bulkTargets: 'bulk_targets',
};

export function pageAccessDocId(userId, pageId) {
  return `${userId}_${pageId}`;
}

export async function commitBatches(db, operations) {
  if (!operations.length) return;
  const CHUNK = 450;
  for (let i = 0; i < operations.length; i += CHUNK) {
    const batch = db.batch();
    for (const op of operations.slice(i, i + CHUNK)) {
      op(batch);
    }
    await batch.commit();
  }
}
