import { api, fetch, tasks } from 'sdk';
import { CONFIG, isConfigured } from './config.js';

/**
 * Tier-1: Deliver via Bot API (<48MB directUrl or any cached telegramFileId).
 */
export async function deliverViaTelegram(chatId, media, caption = '') {
  const textCaption = caption ? `${caption}\n\n🎬 ${media.title || 'HD Media'}` : `🎬 ${media.title || 'HD Media'}`;
  const source = media.telegramFileId || media.directUrl;
  if (!source) return false;

  try {
    if (media.streamType === 'audio') {
      await api.sendAudio({ chat_id: chatId, audio: source, caption: textCaption });
      return true;
    }
    if (media.streamType === 'document') {
      await api.sendDocument({ chat_id: chatId, document: source, caption: textCaption });
      return true;
    }
    await api.sendVideo({
      chat_id: chatId,
      video: source,
      caption: textCaption,
      supports_streaming: true,
    });
    return true;
  } catch (err) {
    console.warn('Tier-1 Bot API delivery failed:', err?.description || err?.message);
    return false;
  }
}

/**
 * Tier-2: Trigger GitHub Actions `download_heavy` repository_dispatch.
 */
export async function dispatchGitHubWorker({ taskId, userId, urlHash, originalUrl }) {
  if (!isConfigured(CONFIG.GITHUB_REPO) || !isConfigured(CONFIG.GITHUB_PAT) || !CONFIG.STORAGE_CHANNEL_ID) {
    return { dispatched: false, reason: 'GITHUB_OR_CHANNEL_NOT_CONFIGURED' };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${CONFIG.GITHUB_REPO}/dispatches`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${CONFIG.GITHUB_PAT}`,
        'User-Agent': 'tgcloud-universal-downloader',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        event_type: 'download_heavy',
        client_payload: {
          task_id: taskId,
          user_id: String(userId),
          url_hash: urlHash,
          url: originalUrl,
          storage_channel_id: String(CONFIG.STORAGE_CHANNEL_ID),
        },
      }),
    });

    return { dispatched: res.status === 204 || res.ok, status: res.status };
  } catch (err) {
    console.error('GitHub dispatch error:', err);
    return { dispatched: false, reason: 'NETWORK_ERROR' };
  }
}

/**
 * Tier-3: Enqueue Streamtape Remote Upload background task (>2GB up to 50GB+).
 */
export async function enqueueTier3RemoteUpload({ taskId, userId, urlHash, sourceUrl }) {
  await tasks.enqueue('remoteUpload', {
    taskId,
    userId,
    urlHash,
    sourceUrl,
  });
}
