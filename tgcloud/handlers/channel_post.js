import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { mediaCache, tasksQueue } from '../schema.js';
import { CONFIG } from '../lib/config.js';
import { recordDownload } from '../lib/users.js';

/**
 * Native tgcloud bridge for Tier-2 2GB GitHub Actions Pyrogram Worker.
 * Listens to posts in STORAGE_CHANNEL_ID with caption:
 *   #TASK:<taskId>:<userId>:<urlHash>
 */
export default async function (channelPost) {
  if (!CONFIG.STORAGE_CHANNEL_ID || channelPost.chat?.id !== Number(CONFIG.STORAGE_CHANNEL_ID)) {
    return;
  }

  const caption = channelPost.caption || '';
  const match = caption.match(/#TASK:([^:\s]+):(\d+):([^\s]+)/);
  if (!match) return;

  const [, taskId, userIdStr, urlHash] = match;
  const userId = Number(userIdStr);

  const fileObj = channelPost.video || channelPost.document;
  if (!fileObj?.file_id) return;

  const isVideo = Boolean(channelPost.video);
  const telegramFileId = fileObj.file_id;

  await db
    .update(mediaCache)
    .set({
      telegramFileId,
      streamType: isVideo ? 'mp4' : 'document',
    })
    .where(eq(mediaCache.urlHash, urlHash));

  await db
    .update(tasksQueue)
    .set({ status: 'ready' })
    .where(eq(tasksQueue.taskId, taskId));

  const task = await db.select().from(tasksQueue).where(eq(tasksQueue.taskId, taskId)).get();
  if (!task || !task.unlocked) return;

  try {
    if (isVideo) {
      await api.sendVideo({
        chat_id: userId,
        video: telegramFileId,
        caption: '✅ Your 2GB Cloud Video is ready!',
        supports_streaming: true,
      });
    } else {
      await api.sendDocument({
        chat_id: userId,
        document: telegramFileId,
        caption: '✅ Your 2GB Cloud File is ready!',
      });
    }
    await recordDownload(userId);
  } catch (err) {
    console.error('Failed to forward 2GB file to user:', err);
  }
}
