import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requestPayout } from '#lib/server/referrals.ts';
import { viewerEmail } from '#lib/server/wallet-billing.ts';

export const prerender = false;

/** Request payout of the referral balance to the E-WIN central wallet (₦1,000 minimum). */
export const POST: RequestHandler = async (event) => {
  const email = await viewerEmail(event);
  if (!email) return json({ ok: false, error: 'Sign in first.' }, { status: 401 });
  const result = await requestPayout(event.platform, email);
  return json(result, { status: result.ok ? 200 : 400 });
};
