import { db, EndpointError } from 'sdk';
import { gt, sql } from 'sdk/db';
import { mediaCache, tasksQueue, users } from '../schema.js';
import { isAdmin, nowSeconds, todayDayKey } from '../lib/users.js';

export default async function (_input, ctx) {
  const callerId = ctx.initData.user.id;
  if (!(await isAdmin(callerId))) {
    throw new EndpointError('Admin access required', { code: 'FORBIDDEN' });
  }

  const now = nowSeconds();
  const today = todayDayKey();

  const totalUsers = await db.$count(users);
  const activeVips = await db.$count(users, gt(users.vipUntil, now));
  const cachedMedia = await db.$count(mediaCache);
  const totalTasks = await db.$count(tasksQueue);

  const agg = await db
    .get(sql`SELECT COALESCE(SUM(total_downloads), 0) AS totalDl, COALESCE(SUM(CASE WHEN last_reset_day = ${today} THEN daily_downloads ELSE 0 END), 0) AS todayDl FROM users`);

  return {
    totalUsers,
    activeVips,
    cachedMedia,
    totalTasks,
    totalDownloads: Number(agg?.totalDl ?? 0),
    todayDownloads: Number(agg?.todayDl ?? 0),
  };
}
