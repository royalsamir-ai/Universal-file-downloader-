import { table, integer, text, boolean, index } from 'sdk/db';

export const users = table('users', {
  tgId: integer('user_id').primaryKey(),
  dailyDownloads: integer('daily_downloads').notNull().default(0),
  totalDownloads: integer('total_downloads').notNull().default(0),
  vipUntil: integer('vip_until').notNull().default(0),
  referrals: integer('referrals').notNull().default(0),
  referredBy: integer('referred_by').notNull().default(0),
  lastResetDay: text('last_reset_day').notNull().default(''),
});

export const mediaCache = table('media_cache', {
  urlHash: text('url_hash').primaryKey(),
  originalUrl: text('original_url').notNull().default(''),
  directUrl: text('direct_url').notNull().default(''),
  streamType: text('stream_type').notNull().default('mp4'),
  telegramFileId: text('telegram_file_id').notNull().default(''),
  streamtapeUrl: text('streamtape_url').notNull().default(''),
  title: text('title').default('HD Media'),
  fileSizeMb: integer('file_size_mb').notNull().default(0),
  sourceUrl: text('source_url').deprecated('replaced by original_url'),
  mediaUrl: text('media_url').deprecated('replaced by direct_url'),
  mediaType: text('media_type').deprecated('replaced by stream_type'),
});

export const tasksQueue = table(
  'tasks_queue',
  {
    taskId: text('task_id').primaryKey(),
    userId: integer('user_id').notNull(),
    urlHash: text('url_hash').notNull(),
    originalUrl: text('original_url').notNull(),
    requiredAds: integer('required_ads').notNull().default(0),
    adsWatched: integer('ads_watched').notNull().default(0),
    unlocked: boolean('unlocked').notNull().default(false),
    status: text('status').notNull().default('ready'),
  },
  (t) => ({
    userIdx: index('idx_tasks_queue_user').on(t.userId, t.status),
  })
);
