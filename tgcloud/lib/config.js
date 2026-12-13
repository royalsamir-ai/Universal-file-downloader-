// Central configuration & secrets for Universal Video Streaming & File Downloader.
// Replace placeholder values before using external integrations.

export const CONFIG = {
  BOT_USERNAME: 'Universalfiledownloader_bot',
  MINI_APP_URL: 'https://app9104915034.tgcloud.ai',

  // Private Telegram channel ID (e.g. -1001234567890) where Tier-2 worker uploads 2GB files
  STORAGE_CHANNEL_ID: -1005772793215,

  // Tier-2 GitHub Actions 2GB Worker
  GITHUB_REPO: 'royalsamir-ai/Universal-file-downloader-',
  GITHUB_PAT: '<YOUR_GITHUB_PERSONAL_ACCESS_TOKEN>',

  // Tier-3 Streamtape Remote Upload (up to 50GB+)
  STREAMTAPE_API_LOGIN: '<YOUR_VALID_STREAMTAPE_LOGIN>',
  STREAMTAPE_API_KEY: '<YOUR_VALID_STREAMTAPE_KEY>',

  // Monetization SDKs & Offerwall
  MONETAG_ZONE_ID: '12479167',
  ADSGRAM_BLOCK_ID: '<YOUR_ADSGRAM_BLOCK_ID>',
  CPI_OFFERWALL_URL: '<YOUR_CPAGRIP_OR_TOROX_OFFERWALL_URL>',

  // Admin Telegram User IDs (if empty, first /admin caller becomes owner in kv)
  ADMIN_IDS: [],

  // Optional Extractors
  TERABOX_API_URL: '<OPTIONAL_PUBLIC_TERABOX_EXTRACTOR_API>',
  COBALT_API_URL: '',
  COBALT_API_KEY: '',

  // Limits
  BOT_API_MAX_MB: 48,
  TIER2_MAX_MB: 1950,
};

export function isConfigured(val) {
  return (
    typeof val === 'string' &&
    val.trim().length > 0 &&
    !val.includes('<YOUR_') &&
    !val.includes('<OPTIONAL_')
  );
}
