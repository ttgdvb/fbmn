import { sqliteTable, text, integer, primaryKey } from 'drizzle-orm/sqlite-core';

export const workspace = sqliteTable('workspace', {
  id: text('id').primaryKey(), platformOwner: text('platform_owner').notNull(),
});
export const users = sqliteTable('users', {
  id: text('id').primaryKey(), name: text('name').notNull(),
  username: text('username').notNull().unique(), salt: text('salt').notNull(),
  passwordHash: text('password_hash').notNull(), owner: integer('owner').notNull().default(0), created: text('created').notNull(),
  active: integer('active').notNull().default(1),
  mustChangePassword: integer('must_change_password').notNull().default(0),
  lastLogin: text('last_login'),
  deletedAt: text('deleted_at'),
});
export const sessions = sqliteTable('sessions', {
  hash: text('hash').primaryKey(), userId: text('user_id').notNull(), expires: integer('expires').notNull(),
});
export const attempts = sqliteTable('attempts', {
  id: text('id').primaryKey(), count: integer('count').notNull(), expires: integer('expires').notNull(),
});
export const settings = sqliteTable('settings', {
  id: text('id').primaryKey(), appId: text('app_id').notNull(),
  appSecret: text('app_secret').notNull(), graphVersion: text('graph_version').notNull(),
  configId: text('config_id').notNull().default(''), updated: text('updated').notNull(),
});
export const connections = sqliteTable('connections', {
  id: text('id').primaryKey(), facebookUserId: text('facebook_user_id').notNull().unique(),
  name: text('name').notNull(), userToken: text('user_token').notNull(),
  expires: integer('expires'), status: text('status').notNull(),
  lastSync: text('last_sync').notNull(), scopes: text('scopes').notNull(), lastError: text('last_error'),
});
export const pages = sqliteTable('pages', {
  id: text('id').primaryKey(), connectionId: text('connection_id').notNull(),
  name: text('name').notNull(), tasks: text('tasks').notNull(), token: text('token'),
  selected: integer('selected').notNull().default(0), branch: text('branch').notNull().default(''),
  status: text('status').notNull(), lastSync: text('last_sync').notNull(),
});
export const oauth = sqliteTable('oauth', {
  state: text('state').primaryKey(), session: text('session').notNull(), expires: integer('expires').notNull(),
});

export const pageAccess = sqliteTable('page_access', {
  userId: text('user_id').notNull().references(() => users.id),
  pageId: text('page_id').notNull().references(() => pages.id),
  role: text('role').notNull(), updated: text('updated').notNull(),
  canPublish: integer('can_publish').notNull().default(0),
  canMessage: integer('can_message').notNull().default(0),
}, table => [primaryKey({ columns: [table.userId, table.pageId] })]);

export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(), actorId: text('actor_id').notNull(),
  actorName: text('actor_name').notNull(), action: text('action').notNull(),
  subject: text('subject').notNull(), detail: text('detail').notNull(), created: text('created').notNull(),
});

export const pageActions = sqliteTable('page_actions', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id),
  pageId: text('page_id').notNull().references(() => pages.id), kind: text('kind').notNull(),
  requestHash: text('request_hash').notNull(), status: text('status').notNull(),
  result: text('result'), created: text('created').notNull(), updated: text('updated').notNull(),
});

export const postDrafts = sqliteTable('post_drafts', {
  id: text('id').primaryKey(), pageId: text('page_id').notNull().references(() => pages.id),
  userId: text('user_id').notNull().references(() => users.id),
  content: text('content').notNull(), media: text('media').notNull(),
  revision: integer('revision').notNull().default(1), status: text('status').notNull().default('draft'),
  postId: text('post_id'), scheduledAt: integer('scheduled_at'),
  created: text('created').notNull(), updated: text('updated').notNull(),
});
export const pageSignals = sqliteTable('page_signals', {
  pageId: text('page_id').primaryKey().references(() => pages.id),
  revision: integer('revision').notNull().default(0), received: integer('received').notNull().default(0),
  subscribed: integer('subscribed').notNull().default(0),
});
export const pageUnreadCounts = sqliteTable('page_unread_counts', {
  pageId:text('page_id').primaryKey().references(()=>pages.id), count:integer('count'),
  checked:integer('checked').notNull().default(0), revision:integer('revision').notNull().default(0),
  error:text('error'), lease:text('lease'), lockUntil:integer('lock_until').notNull().default(0),
});
export const videoUploads = sqliteTable('video_uploads', {
  id: text('id').primaryKey().references(() => pageActions.id),
  userId: text('user_id').notNull().references(() => users.id), pageId: text('page_id').notNull().references(() => pages.id),
  payload: text('payload').notNull(), fileSize: integer('file_size').notNull(),
  session: text('session'), videoId: text('video_id'),
  startOffset: integer('start_offset').notNull().default(0), endOffset: integer('end_offset').notNull().default(0),
  state: text('state').notNull(), expires: integer('expires').notNull(), updated: text('updated').notNull(),
});
export const bulkPosts = sqliteTable('bulk_posts', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id),
  payload: text('payload').notNull(), requestHash: text('request_hash').notNull(), media: text('media').notNull(),
  status: text('status').notNull(), uploadLock: integer('upload_lock').notNull().default(0),
  expires: integer('expires').notNull(), created: text('created').notNull(), updated: text('updated').notNull(),
});
export const bulkTargets = sqliteTable('bulk_targets', {
  id: text('id').primaryKey(), batchId: text('batch_id').notNull().references(() => bulkPosts.id),
  pageId: text('page_id').notNull().references(() => pages.id), pageName: text('page_name').notNull(),
  actionId: text('action_id').notNull().unique(), status: text('status').notNull().default('pending'),
  result: text('result'), error: text('error'), attempts: integer('attempts').notNull().default(1),
  leaseExpires: integer('lease_expires').notNull().default(0), updated: text('updated').notNull(),
});
