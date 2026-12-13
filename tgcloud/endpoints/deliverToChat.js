import { api, db, EndpointError } from 'sdk';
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
  if (!task.unlocked) {
    throw new EndpointError('Watch the required ads first to unlock this file.', {
      code: 'LOCKED',
    });
  }

  const media = await db.select().from(mediaCache).where(eq(mediaCache.urlHash, task.urlHash)).get();
  if (!media) {
    throw new EndpointError('Media record missing', { code: 'MEDIA_NOT_FOUND' });
  }

  // Tier 1: Cached telegramFileId or <=48MB directUrl
  if (media.telegramFileId || (media.directUrl && media.fileSizeMb <= CONFIG.BOT_API_MAX_MB)) {
    const ok = await deliverViaTelegram(userId, media, '📩 Delivered to your Telegram Chat!');
    if (ok) {
      await recordDownload(userId);
      return { tier: 1, delivered: true, message: 'Sent directly to your Telegram chat!' };
    }
  }

  // Tier 3: >2GB up to 50GB+
  if (media.fileSizeMb > CONFIG.TIER2_MAX_MB) {
    await enqueueTier3RemoteUpload({
      taskId,
      userId,
      urlHash: task.urlHash,
      sourceUrl: media.directUrl || task.originalUrl,
    });
    await api
      .sendMessage({
        chat_id: userId,
        text: '☁️ File is over 2GB! Tier-3 Streamtape Cloud Upload started — I will notify you here once ready.',
      })
      .catch(() => {});
    return { tier: 3, delivered: false, message: 'Tier-3 Streamtape upload started!' };
  }

  // Tier 2: 48MB - 2GB GitHub Actions Pyrogram Worker
  const dispatch = await dispatchGitHubWorker({
    taskId,
    userId,
    urlHash: task.urlHash,
    originalUrl: task.originalUrl,
  });

  if (dispatch.dispatched) {
    await api
      .sendMessage({
        chat_id: userId,
        text: '⚙️ Tier-2 2GB Cloud Worker started! Your video/file will arrive in this chat automatically.',
      })
      .catch(() => {});
    return { tier: 2, delivered: false, message: '2GB Cloud Worker started! Check your chat shortly.' };
  }

  return {
    tier: 2,
    delivered: false,
    message: 'Use "Download in Chrome (2GB+ Turbo)" for large files when Tier-2 worker is not configured.',
  };
}
