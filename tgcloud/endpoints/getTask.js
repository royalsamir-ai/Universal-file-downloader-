import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { mediaCache, tasksQueue } from '../schema.js';
import { CONFIG } from '../lib/config.js';
import { getOrCreateUser, isVip } from '../lib/users.js';

export default async function (input, ctx) {
  const userId = ctx.initData.user.id;
  const taskId = typeof input?.taskId === 'string' ? input.taskId.trim() : '';
  if (!taskId) {
    throw new EndpointError('Missing taskId', { code: 'MISSING_TASK_ID' });
  }

  const task = await db.select().from(tasksQueue).where(eq(tasksQueue.taskId, taskId)).get();
  if (!task) {
    throw new EndpointError('Task not found', { code: 'TASK_NOT_FOUND' });
  }
  if (task.userId !== userId) {
    throw new EndpointError('Unauthorized', { code: 'FORBIDDEN' });
  }

  const media = await db.select().from(mediaCache).where(eq(mediaCache.urlHash, task.urlHash)).get();
  const { user } = await getOrCreateUser(userId);
  const vip = isVip(user);

  // If user became VIP since task creation, auto-unlock
  let unlocked = Boolean(task.unlocked);
  if (!unlocked && vip) {
    await db.update(tasksQueue).set({ unlocked: true }).where(eq(tasksQueue.taskId, taskId));
    unlocked = true;
  }

  return {
    taskId: task.taskId,
    userId,
    requiredAds: task.requiredAds,
    adsWatched: task.adsWatched,
    unlocked,
    status: task.status,
    title: media?.title || 'HD Media',
    fileSizeMb: media?.fileSizeMb || 0,
    streamType: media?.streamType || 'mp4',
    directUrl: unlocked ? media?.directUrl || '' : '',
    streamtapeUrl: unlocked ? media?.streamtapeUrl || '' : '',
    telegramFileId: unlocked ? media?.telegramFileId || '' : '',
    isVip: vip,
    referrals: user.referrals,
    botUsername: CONFIG.BOT_USERNAME,
    monetagZoneId: CONFIG.MONETAG_ZONE_ID,
    adsgramBlockId: CONFIG.ADSGRAM_BLOCK_ID,
    cpiOfferwallUrl: CONFIG.CPI_OFFERWALL_URL,
  };
}
