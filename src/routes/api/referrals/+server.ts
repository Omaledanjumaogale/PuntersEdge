import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { referralSummary } from '#lib/server/referrals.ts';
import { viewerEmail } from '#lib/server/wallet-billing.ts';

export const prerender = false;

/** Referral earnings summary for the signed-in viewer (code, downline, wallet). */
export const GET: RequestHandler = async (event) => {
  const email = await viewerEmail(event);
  if (!email) return json({ ok: false, error: 'Sign in first.' }, { status: 401 });
  const summary = await referralSummary(event.platform, email, event.url.origin);
  return json(
    { ok: true, ...summary },
    { headers: { 'cache-control': 'private, no-store' } }
  );
};
