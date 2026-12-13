import { cache, db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { mediaCache, tasksQueue } from '../schema.js';
import { CONFIG } from '../lib/config.js';
import { recordDownload } from '../lib/users.js';
import {
  deliverViaTelegram,
  dispatchGitHubWorker,
  enqueueTier3RemoteUpload,
} from '../lib/dispatcher.js';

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

  if (task.unlocked) {
    return {
      unlocked: true,
      adsWatched: task.adsWatched,
      requiredAds: task.requiredAds,
      directUrl: media?.directUrl || '',
      streamtapeUrl: media?.streamtapeUrl || '',
      telegramFileId: media?.telegramFileId || '',
      streamType: media?.streamType || 'mp4',
    };
  }

  // Enforce 10-second atomic cooldown lock in cache to prevent ad-bypass spamming
  const acquired = await cache.add(`ad_cd:${userId}`, 1, { ttl: 10 });
  if (!acquired) {
    throw new EndpointError('Please wait a few seconds between ad verifications.', {
      code: 'AD_COOLDOWN',
    });
  }

  const nextWatched = task.adsWatched + 1;
  const unlocked = nextWatched >= task.requiredAds;

  await db
    .update(tasksQueue)
    .set({
      adsWatched: nextWatched,
      unlocked,
    })
    .where(eq(tasksQueue.taskId, taskId));

  if (!unlocked) {
    return {
      unlocked: false,
      adsWatched: nextWatched,
      requiredAds: task.requiredAds,
    };
  }

  // Deliver immediately to Telegram chat if <= 48MB or cached telegramFileId
  let delivered = false;
  if (media && (media.telegramFileId || (media.directUrl && media.fileSizeMb <= CONFIG.BOT_API_MAX_MB))) {
    delivered = await deliverViaTelegram(userId, media, '✅ Verified! Here is your file:');
    if (delivered) {
      await recordDownload(userId);
    }
  }

  // If not delivered via Tier 1 and no directUrl/telegramFileId, dispatch Tier 2 or Tier 3
  if (!delivered && media && !media.telegramFileId && !media.directUrl && !media.streamtapeUrl) {
    if (media.fileSizeMb > CONFIG.TIER2_MAX_MB) {
      await enqueueTier3RemoteUpload({
        taskId,
        userId,
        urlHash: task.urlHash,
        sourceUrl: task.originalUrl,
      });
    } else {
      await dispatchGitHubWorker({
        taskId,
        userId,
        urlHash: task.urlHash,
        originalUrl: task.originalUrl,
      });
    }
  }

  return {
    unlocked: true,
    delivered,
    adsWatched: nextWatched,
    requiredAds: task.requiredAds,
    directUrl: media?.directUrl || '',
    streamtapeUrl: media?.streamtapeUrl || '',
    telegramFileId: media?.telegramFileId || '',
    streamType: media?.streamType || 'mp4',
  };
}
