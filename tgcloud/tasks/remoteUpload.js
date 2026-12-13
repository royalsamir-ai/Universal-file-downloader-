import { api, db, fetch, tasks } from 'sdk';
import { eq } from 'sdk/db';
import { mediaCache } from '../schema.js';
import { CONFIG, isConfigured } from '../lib/config.js';

const MAX_POLL_ATTEMPTS = 20;

export default async function (input) {
  const { taskId, userId, urlHash, sourceUrl, remoteId, attempt = 0 } = input || {};
  if (!userId || !urlHash) return;

  if (!isConfigured(CONFIG.STREAMTAPE_API_LOGIN) || !isConfigured(CONFIG.STREAMTAPE_API_KEY)) {
    await api
      .sendMessage({
        chat_id: userId,
        text: '⚠️ Streamtape API credentials are not configured for Tier-3 (>2GB) remote uploads.',
      })
      .catch(() => {});
    return;
  }

  const login = encodeURIComponent(CONFIG.STREAMTAPE_API_LOGIN);
  const key = encodeURIComponent(CONFIG.STREAMTAPE_API_KEY);

  // Step 1: Start remote upload if no remoteId yet
  if (!remoteId) {
    if (!sourceUrl) return;
    const addUrl = `https://api.streamtape.com/remotedl/add?login=${login}&key=${key}&url=${encodeURIComponent(sourceUrl)}`;
    const res = await fetch(addUrl);

    if (res.status === 403) {
      await api
        .sendMessage({
          chat_id: userId,
          text: '❌ Streamtape authentication failed (403). Please check STREAMTAPE_API_LOGIN / STREAMTAPE_API_KEY.',
        })
        .catch(() => {});
      return;
    }

    if (res.status !== 200) {
      await api
        .sendMessage({
          chat_id: userId,
          text: `❌ Streamtape remote upload failed (HTTP ${res.status}).`,
        })
        .catch(() => {});
      return;
    }

    const data = await res.json();
    const newRemoteId = data?.result?.id;
    if (!newRemoteId) {
      await api
        .sendMessage({
          chat_id: userId,
          text: '❌ Streamtape did not accept the remote URL.',
        })
        .catch(() => {});
      return;
    }

    await tasks.enqueue(
      'remoteUpload',
      { taskId, userId, urlHash, remoteId: newRemoteId, attempt: 1 },
      { delay: 30 }
    );
    return;
  }

  // Step 2: Poll remote upload status
  const statusUrl = `https://api.streamtape.com/remotedl/status?login=${login}&key=${key}&id=${encodeURIComponent(remoteId)}`;
  const res = await fetch(statusUrl);
  if (res.status === 403 || res.status !== 200) return;

  const data = await res.json();
  const info = data?.result?.[remoteId];
  if (!info) return;

  if (info.status === 'finished' && info.url) {
    await db
      .update(mediaCache)
      .set({ streamtapeUrl: info.url })
      .where(eq(mediaCache.urlHash, urlHash));

    await api
      .sendMessage({
        chat_id: userId,
        text: `☁️ <b>Tier-3 Cloud Upload Complete!</b>\n\nYour large file is ready for high-speed streaming & download:`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🚀 Open Streamtape Download', url: info.url }]],
        },
      })
      .catch(() => {});
    return;
  }

  if (info.status === 'error') {
    await api
      .sendMessage({
        chat_id: userId,
        text: '❌ Streamtape remote upload encountered an error on this source URL.',
      })
      .catch(() => {});
    return;
  }

  if (attempt < MAX_POLL_ATTEMPTS) {
    await tasks.enqueue(
      'remoteUpload',
      { taskId, userId, urlHash, remoteId, attempt: attempt + 1 },
      { delay: 30 }
    );
  }
}
