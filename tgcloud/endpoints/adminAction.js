import { api, db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { grantVipHours, isAdmin } from '../lib/users.js';

export default async function (input, ctx) {
  const callerId = ctx.initData.user.id;
  if (!(await isAdmin(callerId))) {
    throw new EndpointError('Admin access required', { code: 'FORBIDDEN' });
  }

  const action = String(input?.action || '');

  if (action === 'grantVip') {
    const targetId = Number(input?.targetUserId);
    const hours = Math.max(1, Number(input?.hours || 168));
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new EndpointError('Invalid targetUserId', { code: 'INVALID_USER' });
    }
    const vipUntil = await grantVipHours(targetId, hours);
    await api
      .sendMessage({
        chat_id: targetId,
        text: `👑 Admin granted you <b>${hours} hours</b> of Unlimited Ad-Free VIP!`,
        parse_mode: 'HTML',
      })
      .catch(() => {});
    return { ok: true, message: `Granted ${hours}h VIP to ${targetId}`, vipUntil };
  }

  if (action === 'revokeVip') {
    const targetId = Number(input?.targetUserId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new EndpointError('Invalid targetUserId', { code: 'INVALID_USER' });
    }
    await db.update(users).set({ vipUntil: 0 }).where(eq(users.tgId, targetId));
    return { ok: true, message: `Revoked VIP for ${targetId}` };
  }

  if (action === 'broadcast') {
    const text = String(input?.text || '').trim();
    if (!text) {
      throw new EndpointError('Broadcast text cannot be empty', { code: 'EMPTY_TEXT' });
    }
    const rows = await db.select({ tgId: users.tgId }).from(users).limit(200).all();
    let sent = 0;
    for (const row of rows) {
      try {
        await api.sendMessage({ chat_id: row.tgId, text });
        sent += 1;
      } catch {
        // user blocked bot
      }
    }
    return { ok: true, message: `Broadcast sent to ${sent}/${rows.length} users` };
  }

  throw new EndpointError('Unknown admin action', { code: 'UNKNOWN_ACTION' });
}
