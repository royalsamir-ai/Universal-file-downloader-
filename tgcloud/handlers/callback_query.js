import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { mediaCache, tasksQueue } from '../schema.js';
import { CONFIG } from '../lib/config.js';
import { getOrCreateUser, isVip, nowSeconds } from '../lib/users.js';
import { deliverViaTelegram, dispatchGitHubWorker, enqueueTier3RemoteUpload } from '../lib/dispatcher.js';

export default async function (callbackQuery) {
  const chatId = callbackQuery.message?.chat?.id ?? callbackQuery.from.id;
  const userId = callbackQuery.from.id;
  const data = callbackQuery.data || '';

  await api.answerCallbackQuery({ callback_query_id: callbackQuery.id }).catch(() => {});

  if (data === 'paste_link') {
    await api.sendMessage({
      chat_id: chatId,
      text: '🎬 Simply paste any video or file URL here in chat and I will prepare HD streaming & download options!',
    });
    return;
  }

  if (data === 'trending_help') {
    await api.sendMessage({
      chat_id: chatId,
      text:
        '🔥 <b>Supported Sources & 3-Tier Engine</b>\n\n' +
        '• YouTube, Instagram, Facebook, X, Reddit, TikTok\n' +
        '• TeraBox / Diskwala\n' +
        '• Direct `.mp4`, `.mkv`, `.m3u8`, `.zip`, `.pdf`, `.apk`\n\n' +
        '<b>Delivery Tiers:</b>\n' +
        '1️⃣ &lt;48MB: Instant Bot API upload\n' +
        '2️⃣ 48MB–2GB: GitHub Actions Pyrogram Cloud Uploader\n' +
        '3️⃣ &gt;2GB–50GB+: Streamtape Remote Upload + Chrome Turbo',
      parse_mode: 'HTML',
    });
    return;
  }

  if (data === 'refer_earn') {
    const { user } = await getOrCreateUser(userId);
    const refLink = `https://t.me/${CONFIG.BOT_USERNAME}?start=ref_${userId}`;
    const remaining = 3 - (user.referrals % 3);
    await api.sendMessage({
      chat_id: chatId,
      text:
        `🎁 <b>Refer & Earn Free 24h VIP!</b>\n\n` +
        `Every <b>3 friends</b> who join using your link = <b>+24 Hours Unlimited Ad-Free VIP</b>!\n\n` +
        `• Your Referrals: <b>${user.referrals}</b>\n` +
        `• Next VIP in: <b>${remaining}</b> more friend(s)\n\n` +
        `🔗 Share this link:\n<code>${refLink}</code>`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (data === 'vip_status') {
    const { user } = await getOrCreateUser(userId);
    const now = nowSeconds();
    const vip = isVip(user, now);
    const hoursLeft = vip ? Math.ceil((user.vipUntil - now) / 3600) : 0;
    await api.sendMessage({
      chat_id: chatId,
      text:
        `👑 <b>Your VIP & Usage Stats</b>\n\n` +
        `• Status: <b>${vip ? `VIP Active (${hoursLeft}h left)` : 'Free Tier'}</b>\n` +
        `• Today's Downloads: <b>${user.dailyDownloads}</b>\n` +
        `• Total Downloads: <b>${user.totalDownloads}</b>\n` +
        `• Referrals: <b>${user.referrals}</b>`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (data.startsWith('deliver_chat:')) {
    const taskId = data.slice('deliver_chat:'.length);
    const task = await db.select().from(tasksQueue).where(eq(tasksQueue.taskId, taskId)).get();
    if (!task || !task.unlocked) {
      await api.sendMessage({ chat_id: chatId, text: '🔒 Please unlock this task in the Mini App first.' });
      return;
    }
    const media = await db.select().from(mediaCache).where(eq(mediaCache.urlHash, task.urlHash)).get();
    if (!media) return;

    if (media.telegramFileId || (media.directUrl && media.fileSizeMb < CONFIG.BOT_API_MAX_MB)) {
      const ok = await deliverViaTelegram(chatId, media);
      if (ok) return;
    }

    if (media.fileSizeMb > CONFIG.TIER2_MAX_MB) {
      await enqueueTier3RemoteUpload({
        taskId: task.taskId,
        userId,
        urlHash: task.urlHash,
        sourceUrl: media.directUrl || task.originalUrl,
      });
      await api.sendMessage({
        chat_id: chatId,
        text: '☁️ File is over 2GB! Started Tier-3 Streamtape Cloud Upload — I will notify you as soon as it is ready.',
      });
      return;
    }

    const res = await dispatchGitHubWorker({
      taskId: task.taskId,
      userId,
      urlHash: task.urlHash,
      originalUrl: task.originalUrl,
    });
    await api.sendMessage({
      chat_id: chatId,
      text: res.dispatched
        ? '⚙️ Tier-2 2GB Cloud Worker started! Your file will arrive in this chat automatically once uploaded.'
        : '⚠️ Tier-2 2GB Worker is not configured yet. Please use Chrome Turbo Download in the Mini App.',
    });
  }
}
