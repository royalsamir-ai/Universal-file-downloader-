import { api, db, kv } from 'sdk';
import { eq, sql } from 'sdk/db';
import { users } from '../schema.js';
import { CONFIG } from './config.js';

export function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function todayDayKey() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Fetch or create a user. Automatically resets dailyDownloads when UTC day changes.
 * Returns { user, isNew }.
 */
export async function getOrCreateUser(tgId) {
  const today = todayDayKey();
  let user = await db.select().from(users).where(eq(users.tgId, tgId)).get();

  if (!user) {
    const [inserted] = await db
      .insert(users)
      .values({
        tgId,
        dailyDownloads: 0,
        totalDownloads: 0,
        vipUntil: 0,
        referrals: 0,
        referredBy: 0,
        lastResetDay: today,
      })
      .onConflictDoNothing({ target: users.tgId })
      .returning();

    user = inserted ?? (await db.select().from(users).where(eq(users.tgId, tgId)).get());
    return { user, isNew: Boolean(inserted) };
  }

  if (user.lastResetDay !== today) {
    const [updated] = await db
      .update(users)
      .set({
        dailyDownloads: 0,
        lastResetDay: today,
      })
      .where(eq(users.tgId, tgId))
      .returning();

    if (updated) user = updated;
  }

  return { user, isNew: false };
}

export function isVip(user, now = nowSeconds()) {
  return Boolean(user && user.vipUntil > now);
}

/**
 * Progressive Ad Escalation:
 * - First-ever download (totalDownloads === 0) OR VIP -> 0 ads
 * - Base = 2 ads; +1 ad every 10 total downloads, capped at 7 ads max.
 */
export function calculateRequiredAds(user) {
  if (isVip(user) || user.totalDownloads === 0) return 0;
  return Math.min(7, 2 + Math.floor(user.totalDownloads / 10));
}

export async function isAdmin(tgId) {
  if (Array.isArray(CONFIG.ADMIN_IDS) && CONFIG.ADMIN_IDS.includes(tgId)) return true;
  const ownerId = await kv.get('bot:owner_id').catch(() => null);
  return ownerId === tgId;
}

export async function recordDownload(tgId) {
  await db
    .update(users)
    .set({
      dailyDownloads: sql`${users.dailyDownloads} + 1`,
      totalDownloads: sql`${users.totalDownloads} + 1`,
    })
    .where(eq(users.tgId, tgId));
}

export async function grantVipHours(tgId, hours = 24) {
  const { user } = await getOrCreateUser(tgId);
  const now = nowSeconds();
  const base = Math.max(now, user.vipUntil || 0);
  const vipUntil = base + hours * 3600;

  await db.update(users).set({ vipUntil }).where(eq(users.tgId, tgId));
  return vipUntil;
}

/**
 * Credit a unique referral when a brand new user joins via /start ref_<id>.
 * Every 3 referrals grants +24h VIP and notifies the referrer.
 */
export async function processReferral(newUserId, referrerId) {
  if (!referrerId || referrerId === newUserId || !Number.isInteger(referrerId)) return;

  const newUserRow = await db.select().from(users).where(eq(users.tgId, newUserId)).get();
  if (!newUserRow || newUserRow.referredBy !== 0) return;

  const referrer = await db.select().from(users).where(eq(users.tgId, referrerId)).get();
  if (!referrer) return;

  await db.update(users).set({ referredBy: referrerId }).where(eq(users.tgId, newUserId));

  const [updatedReferrer] = await db
    .update(users)
    .set({ referrals: sql`${users.referrals} + 1` })
    .where(eq(users.tgId, referrerId))
    .returning();

  const totalRefs = updatedReferrer?.referrals ?? referrer.referrals + 1;

  if (totalRefs % 3 === 0) {
    await grantVipHours(referrerId, 24);
    await api
      .sendMessage({
        chat_id: referrerId,
        text: `🎉 <b>3 Referrals Reached!</b> (${totalRefs} total)\n\n👑 You've unlocked <b>+24 Hours Unlimited VIP (No Ads)</b>!`,
        parse_mode: 'HTML',
      })
      .catch(() => {});
  } else {
    const remaining = 3 - (totalRefs % 3);
    await api
      .sendMessage({
        chat_id: referrerId,
        text: `🎁 New friend joined via your referral link! Invite <b>${remaining} more</b> friend(s) to unlock <b>+24h Free VIP</b>.`,
        parse_mode: 'HTML',
      })
      .catch(() => {});
  }
}
