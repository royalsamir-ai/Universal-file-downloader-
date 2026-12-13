import { api, db, kv } from 'sdk';
import { tasksQueue } from '../schema.js';
import { CONFIG, isConfigured } from '../lib/config.js';
import {
  calculateRequiredAds,
  getOrCreateUser,
  isAdmin,
  isVip,
  processReferral,
  recordDownload,
} from '../lib/users.js';
import { extractMedia } from '../lib/extractor.js';
import { deliverViaTelegram } from '../lib/dispatcher.js';

function extractFirstUrl(text) {
  if (!text) return null;
  const match = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/i);
  return match ? match[0] : null;
}

function generateTaskId(userId) {
  return `t_${userId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function ensureCommandsRegistered() {
  const already = await kv.get('bot:commands_set').catch(() => null);
  if (already) return;
  try {
    await api.setMyCommands({
      commands: [
        { command: 'start', description: 'Open Universal Downloader menu' },
        { command: 'vip', description: 'VIP Status & Referral / Offerwall' },
        { command: 'help', description: 'Supported links & 3-Tier Guide' },
      ],
    });
    await kv.set('bot:commands_set', true, { ttl: 86400 * 7 }).catch(() => {});
  } catch {
    // ignore transient Bot API rate limit
  }
}

async function sendMainMenu(chatId) {
  await api.sendMessage({
    chat_id: chatId,
    text:
      '👋 <b>Welcome to Universal Video Streaming & File Downloader!</b>\n\n' +
      'Koi bhi link bhejo — <b>TeraBox, YouTube, Instagram, X, Reddit, TikTok ya Direct File (.mp4/.mkv/.m3u8/.zip/.apk)</b>.\n\n' +
      '⚡ <b>3-Tier Engine:</b>\n' +
      '• <b>&lt;48MB:</b> Instant Telegram Chat Delivery\n' +
      '• <b>48MB–2GB:</b> 2GB Telegram Cloud Upload + Chrome Turbo\n' +
      '• <b>2GB–50GB+:</b> Streamtape Cloud + In-App HD Player',
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🎬 Paste Any Link', callback_data: 'paste_link' },
          { text: '🔥 Trending / Help', callback_data: 'trending_help' },
        ],
        [
          { text: '🎁 Refer & Earn (Free VIP)', callback_data: 'refer_earn' },
          { text: '👑 VIP Status', callback_data: 'vip_status' },
        ],
      ],
    },
  });
}

export default async function (message) {
  const chatId = message.chat.id;
  const userId = message.from?.id ?? chatId;
  const text = (message.text || message.caption || '').trim();
  if (!text) return;

  const { user, isNew } = await getOrCreateUser(userId);
  const parts = text.split(/\s+/);
  const cmd = parts[0].split('@')[0].toLowerCase();

  if (cmd === '/start') {
    await ensureCommandsRegistered();

    const startArg = parts[1] || '';
    if (isNew && startArg.startsWith('ref_')) {
      const referrerId = Number(startArg.slice(4));
      await processReferral(userId, referrerId);
    }

    await sendMainMenu(chatId);
    return;
  }

  if (cmd === '/vip') {
    const vipActive = isVip(user);
    const refLink = `https://t.me/${CONFIG.BOT_USERNAME}?start=ref_${userId}`;
    await api.sendMessage({
      chat_id: chatId,
      text:
        `👑 <b>VIP Status:</b> ${vipActive ? 'ACTIVE (0 Ads!)' : 'Free Tier'}\n` +
        `🎁 <b>Referrals:</b> ${user.referrals} (Har 3 referrals par +24h Free VIP!)\n\n` +
        `🔗 <b>Your Referral Link:</b>\n<code>${refLink}</code>`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (cmd === '/help') {
    await api.sendMessage({
      chat_id: chatId,
      text:
        '🔥 <b>Supported Platforms & Features</b>\n\n' +
        '• YouTube, Instagram, Facebook, X, TikTok, Reddit\n' +
        '• TeraBox / Diskwala (via configured extractor)\n' +
        '• Direct `.mp4`, `.mkv`, `.m3u8`, `.zip`, `.pdf`, `.apk`\n\n' +
        'Simply paste any link below to stream online or download up to 50GB+!',
      parse_mode: 'HTML',
    });
    return;
  }

  if (cmd === '/admin') {
    const existingOwner = await kv.get('bot:owner_id').catch(() => null);
    if (!existingOwner && (!CONFIG.ADMIN_IDS || CONFIG.ADMIN_IDS.length === 0)) {
      await kv.set('bot:owner_id', userId).catch(() => {});
    }
    if (!(await isAdmin(userId))) {
      await api.sendMessage({ chat_id: chatId, text: '⛔ Admin access only.' });
      return;
    }
    const adminUrl = `${CONFIG.MINI_APP_URL.replace(/\/+$/, '')}/?admin=1`;
    await api.sendMessage({
      chat_id: chatId,
      text: '🛡️ <b>Admin Panel Ready</b>\n\nOpen the Admin Dashboard to view live users, downloads, grant VIP, or send broadcasts:',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '🛡️ Open Admin Panel', web_app: { url: adminUrl } }]],
      },
    });
    return;
  }

  const url = extractFirstUrl(text);
  if (!url) {
    await api.sendMessage({
      chat_id: chatId,
      text: '🔗 Please paste a valid HTTP/HTTPS video or file link.',
    });
    return;
  }

  const statusMsg = await api.sendMessage({
    chat_id: chatId,
    text: '⏳ Analyzing link & preparing stream/download...',
  });

  try {
    const media = await extractMedia(url);
    if (!media) {
      await api.editMessageText({
        chat_id: chatId,
        message_id: statusMsg.message_id,
        text:
          '❌ Could not extract a direct video/file URL from that link.\n\n' +
          'Supported right now: Direct `.mp4`/`.mkv`/`.m3u8`/`.pdf`/`.zip`/`.apk` links, X/Twitter, TikTok, Reddit, and public YouTube.\n' +
          '<i>(Tip: For Instagram/protected sites, configure Tier-2 GitHub Worker in config.js.)</i>',
        parse_mode: 'HTML',
      });
      return;
    }

    const hasAdNetwork = isConfigured(CONFIG.MONETAG_ZONE_ID) || isConfigured(CONFIG.ADSGRAM_BLOCK_ID);
    const requiredAds = hasAdNetwork ? calculateRequiredAds(user) : 0;
    const taskId = generateTaskId(userId);
    const unlocked = requiredAds === 0;

    await db.insert(tasksQueue).values({
      taskId,
      userId,
      urlHash: media.urlHash,
      originalUrl: media.originalUrl,
      requiredAds,
      adsWatched: 0,
      unlocked,
      status: 'ready',
    });

    const miniAppUrl = `${CONFIG.MINI_APP_URL.replace(/\/+$/, '')}/?task=${encodeURIComponent(taskId)}`;
    const canInstantDeliver =
      unlocked &&
      (Boolean(media.telegramFileId) ||
        (Boolean(media.directUrl) && media.fileSizeMb <= CONFIG.BOT_API_MAX_MB));

    if (canInstantDeliver) {
      const delivered = await deliverViaTelegram(
        chatId,
        media,
        user.totalDownloads === 0
          ? '🎁 First Download FREE! Instant Hook Delivery'
          : '👑 VIP Instant Delivery'
      );
      if (delivered) {
        await recordDownload(userId);
      }
    }

    const sizeBadge = media.fileSizeMb > 0 ? `📦 ~${media.fileSizeMb} MB` : '📦 Streaming / Cloud Ready';
    const buttonText = unlocked
      ? '🎬 Open Stream & Chrome 2GB+ Player'
      : `🔓 Verify & Get Video (${requiredAds} Ad${requiredAds > 1 ? 's' : ''})`;

    await api.editMessageText({
      chat_id: chatId,
      message_id: statusMsg.message_id,
      text:
        `✅ <b>Link Ready!</b>\n` +
        `🎬 <b>${(media.title || 'HD Media').replace(/[<>&]/g, '')}</b>\n` +
        `${sizeBadge}\n\n` +
        (unlocked
          ? 'Stream online in HD, download at turbo speed in Chrome (2GB+), or send to Telegram chat:'
          : `Watch ${requiredAds} short ad(s) in the Mini App to unlock streaming & 2GB+ turbo download:`),
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: buttonText, web_app: { url: miniAppUrl } }]],
      },
    });
  } catch (err) {
    console.error('Message handler error:', err);
    await api
      .editMessageText({
        chat_id: chatId,
        message_id: statusMsg.message_id,
        text: '❌ Could not process that link right now. Please try again in a moment.',
      })
      .catch(() => {});
  }
}
