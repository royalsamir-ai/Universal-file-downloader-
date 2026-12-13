import { cache, db, fetch } from 'sdk';
import { eq } from 'sdk/db';
import { mediaCache } from '../schema.js';
import { CONFIG, isConfigured } from './config.js';

const COBALT_ENDPOINTS = [
  'https://api.cobalt.tools/',
  'https://cobalt-api.kwiatekmiki.com/',
  'https://cobalt.canine.tools/',
];

const INVIDIOUS_INSTANCES = ['https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://yewtu.be'];
const PIPED_INSTANCES = ['https://pipedapi.kavin.rocks', 'https://pipedapi.tokhmi.xyz'];

const DIRECT_EXTS = ['.mp4', '.mkv', '.m3u8', '.webm', '.mov', '.mp3', '.m4a', '.zip', '.pdf', '.apk'];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

export function hashUrl(url) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < url.length; i++) {
    const ch = url.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}_${url.length}`;
}

async function probeHeadMb(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': BROWSER_UA } });
    if (!res.ok) return 0;
    const len = res.headers.get('content-length');
    if (len && /^\d+$/.test(len)) {
      return Math.max(1, Math.round(Number(len) / (1024 * 1024)));
    }
  } catch {
    // ignore
  }
  return 0;
}

function detectStreamType(url, fallback = 'mp4') {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8')) return 'hls';
  if (lower.includes('.mp3') || lower.includes('.m4a')) return 'audio';
  if (lower.includes('.pdf') || lower.includes('.zip') || lower.includes('.apk') || lower.includes('.mkv')) {
    return 'document';
  }
  return fallback;
}

// Route A: TeraBox / Diskwala
async function extractTeraBox(url) {
  if (!isConfigured(CONFIG.TERABOX_API_URL)) return null;
  try {
    const sep = CONFIG.TERABOX_API_URL.includes('?') ? '&' : '?';
    const res = await fetch(`${CONFIG.TERABOX_API_URL}${sep}url=${encodeURIComponent(url)}`, {
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const directUrl = data.direct_link || data.download_link || data.stream_url || data.dlink || data.url;
    if (!directUrl) return null;
    const sizeMb = data.size_mb ? Math.round(Number(data.size_mb)) : await probeHeadMb(directUrl);
    return {
      directUrl,
      streamType: detectStreamType(directUrl, 'mp4'),
      title: data.file_name || data.title || 'TeraBox File',
      fileSizeMb: sizeMb,
    };
  } catch {
    return null;
  }
}

// Route B helpers: zero-auth platform extractors + Cobalt v10 failover
async function extractTwitter(url) {
  const m = url.match(/(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i);
  if (!m) return null;
  for (const base of ['https://api.fxtwitter.com', 'https://api.vxtwitter.com']) {
    try {
      const res = await fetch(`${base}/${m[1]}/status/${m[2]}`, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const fx = data?.tweet?.media?.videos?.[0];
      if (fx?.url) {
        return { directUrl: fx.url, streamType: 'mp4', title: data.tweet.text?.slice(0, 80) || 'X Video', fileSizeMb: 0 };
      }
      const vx = data?.media_extended?.find((i) => i.type === 'video' || i.type === 'gif');
      if (vx?.url) {
        return { directUrl: vx.url, streamType: 'mp4', title: data.text?.slice(0, 80) || 'X Video', fileSizeMb: 0 };
      }
    } catch {
      // next
    }
  }
  return null;
}

async function extractTikTok(url) {
  try {
    const res = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const d = (await res.json())?.data;
    if (d?.play) {
      return { directUrl: d.hdplay || d.play, streamType: 'mp4', title: d.title?.slice(0, 80) || 'TikTok Video', fileSizeMb: 0 };
    }
  } catch {
    // ignore
  }
  return null;
}

async function extractReddit(url) {
  try {
    const clean = url.split('?')[0].replace(/\/+$/, '');
    const res = await fetch(`${clean}.json`, { headers: { 'User-Agent': 'UniversalDownloaderBot/1.0' } });
    if (!res.ok) return null;
    const post = (await res.json())?.[0]?.data?.children?.[0]?.data;
    const rv = post?.secure_media?.reddit_video || post?.media?.reddit_video;
    if (rv?.fallback_url) {
      return { directUrl: rv.fallback_url.replace(/&amp;/g, '&'), streamType: 'mp4', title: post.title?.slice(0, 80) || 'Reddit Video', fileSizeMb: 0 };
    }
  } catch {
    // ignore
  }
  return null;
}

async function extractInstagram(url) {
  const m = url.match(/instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  if (!m) return null;
  try {
    const res = await fetch(`https://www.instagram.com/p/${m[1]}/embed/captioned/`, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const videoMatch =
      html.match(/"video_url":"(https:[^"]+)"/) ||
      html.match(/"playable_url":"(https:[^"]+)"/) ||
      html.match(/<video[^>]+src=["'](https:[^"']+)["']/i);
    if (videoMatch?.[1]) {
      const directUrl = decodeHtmlEntities(videoMatch[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/'));
      return { directUrl, streamType: 'mp4', title: 'Instagram Video', fileSizeMb: 0 };
    }
  } catch {
    // ignore
  }
  return null;
}

async function extractViaHtmlFallback(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (ct.startsWith('video/') || ct.startsWith('application/')) {
      const len = res.headers.get('content-length');
      const mb = len && /^\d+$/.test(len) ? Math.max(1, Math.round(Number(len) / (1024 * 1024))) : 0;
      return { directUrl: res.url || url, streamType: ct.startsWith('video/') ? 'mp4' : 'document', title: 'Direct File', fileSizeMb: mb };
    }
    const html = await res.text();
    const ogMatch =
      html.match(/<meta[^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["'][^>]+content=["'](https?:[^"']+)["']/i) ||
      html.match(/<(?:video|source)[^>]+src=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
    if (ogMatch?.[1]) {
      const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
      return {
        directUrl: decodeHtmlEntities(ogMatch[1]),
        streamType: 'mp4',
        title: titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).slice(0, 80) : 'Extracted Video',
        fileSizeMb: 0,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

async function extractYouTube(url) {
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
  if (!m) return null;
  const videoId = m[1];

  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const res = await fetch(`${base}/api/v1/videos/${videoId}`, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const streams = Array.isArray(data?.formatStreams) ? data.formatStreams : [];
      const best =
        streams.find((s) => s.container === 'mp4' && s.qualityLabel === '720p') ||
        streams.find((s) => s.container === 'mp4') ||
        streams[0];
      if (best?.url) {
        return { directUrl: best.url, streamType: 'mp4', title: data.title?.slice(0, 80) || 'YouTube Video', fileSizeMb: 0 };
      }
    } catch {
      // next
    }
  }

  for (const base of PIPED_INSTANCES) {
    try {
      const res = await fetch(`${base}/streams/${videoId}`, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const muxed = (data?.videoStreams || []).filter((s) => !s.videoOnly && s.url);
      const best = muxed.find((s) => s.quality === '720p') || muxed[0];
      if (best?.url) {
        return { directUrl: best.url, streamType: 'mp4', title: data.title?.slice(0, 80) || 'YouTube Video', fileSizeMb: 0 };
      }
    } catch {
      // next
    }
  }
  return null;
}

async function extractViaCobalt(url) {
  const endpoints = isConfigured(CONFIG.COBALT_API_URL)
    ? [CONFIG.COBALT_API_URL, ...COBALT_ENDPOINTS]
    : COBALT_ENDPOINTS;

  for (const endpoint of endpoints) {
    try {
      const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': BROWSER_UA };
      if (isConfigured(CONFIG.COBALT_API_KEY) && endpoint === CONFIG.COBALT_API_URL) {
        headers.Authorization = `Api-Key ${CONFIG.COBALT_API_KEY}`;
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url, videoQuality: '1080', filenameStyle: 'basic' }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if ((data.status === 'tunnel' || data.status === 'redirect') && data.url) {
        return {
          directUrl: data.url,
          streamType: detectStreamType(data.filename || data.url, 'mp4'),
          title: data.filename || 'HD Video',
          fileSizeMb: 0,
        };
      }
      if (data.status === 'picker' && Array.isArray(data.picker) && data.picker[0]?.url) {
        return { directUrl: data.picker[0].url, streamType: 'mp4', title: 'HD Media', fileSizeMb: 0 };
      }
    } catch {
      // next
    }
  }
  return null;
}

/**
 * Universal 3-Route Extractor (never fetches binary video bodies >30MB).
 */
export async function extractMedia(rawUrl) {
  const originalUrl = rawUrl.trim();
  const urlHash = hashUrl(originalUrl);

  const memHit = await cache.get(`media:${urlHash}`).catch(() => null);
  if (memHit) return memHit;

  const dbHit = await db.select().from(mediaCache).where(eq(mediaCache.urlHash, urlHash)).get();
  if (dbHit && (dbHit.directUrl || dbHit.telegramFileId || dbHit.streamtapeUrl)) {
    await cache.set(`media:${urlHash}`, dbHit, { ttl: 3600 }).catch(() => {});
    return dbHit;
  }

  let extracted = null;
  const lower = originalUrl.toLowerCase();

  // Route C: Direct .mp4, .mkv, .m3u8, .zip, .pdf, .apk
  try {
    const pathname = new URL(originalUrl).pathname.toLowerCase();
    if (DIRECT_EXTS.some((ext) => pathname.endsWith(ext))) {
      const fileSizeMb = await probeHeadMb(originalUrl);
      extracted = {
        directUrl: originalUrl,
        streamType: detectStreamType(pathname, 'mp4'),
        title: pathname.split('/').pop() || 'Direct File',
        fileSizeMb,
      };
    }
  } catch {
    // invalid URL
  }

  // Route A: TeraBox / Diskwala
  if (!extracted && (lower.includes('terabox') || lower.includes('diskwala') || lower.includes('1024tera'))) {
    extracted = await extractTeraBox(originalUrl);
  }

  // Route B: Social & Streaming Platforms + Cobalt v10
  if (!extracted && (lower.includes('twitter.com') || lower.includes('x.com'))) {
    extracted = await extractTwitter(originalUrl);
  }
  if (!extracted && lower.includes('tiktok.com')) {
    extracted = await extractTikTok(originalUrl);
  }
  if (!extracted && lower.includes('reddit.com')) {
    extracted = await extractReddit(originalUrl);
  }
  if (!extracted && lower.includes('instagram.com')) {
    extracted = await extractInstagram(originalUrl);
  }
  if (!extracted && (lower.includes('youtube.com') || lower.includes('youtu.be'))) {
    extracted = await extractYouTube(originalUrl);
  }
  if (!extracted) {
    extracted = await extractViaCobalt(originalUrl);
  }
  if (!extracted) {
    extracted = await extractViaHtmlFallback(originalUrl);
  }

  if (extracted && extracted.directUrl && !extracted.fileSizeMb) {
    extracted.fileSizeMb = await probeHeadMb(extracted.directUrl);
  }

  const tier2Configured =
    isConfigured(CONFIG.GITHUB_REPO) &&
    isConfigured(CONFIG.GITHUB_PAT) &&
    Boolean(CONFIG.STORAGE_CHANNEL_ID);

  if (!extracted?.directUrl && !dbHit?.telegramFileId && !dbHit?.streamtapeUrl && !tier2Configured) {
    return null;
  }

  // Even if direct extraction fails (e.g., complex site needing yt-dlp),
  // return a placeholder record so Tier-2 GitHub Actions worker can handle it.
  const record = {
    urlHash,
    originalUrl,
    directUrl: extracted?.directUrl || '',
    streamType: extracted?.streamType || 'mp4',
    telegramFileId: dbHit?.telegramFileId || '',
    streamtapeUrl: dbHit?.streamtapeUrl || '',
    title: extracted?.title || 'Media Download',
    fileSizeMb: extracted?.fileSizeMb || 0,
  };

  await db
    .insert(mediaCache)
    .values(record)
    .onConflictDoUpdate({
      target: mediaCache.urlHash,
      set: {
        originalUrl: record.originalUrl,
        directUrl: record.directUrl,
        streamType: record.streamType,
        title: record.title,
        fileSizeMb: record.fileSizeMb,
      },
    });

  await cache.set(`media:${urlHash}`, record, { ttl: 3600 }).catch(() => {});
  return record;
}
