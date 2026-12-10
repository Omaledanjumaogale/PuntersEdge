import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { captureReferral, isValidReferralCode } from '#lib/server/referrals.ts';
import { viewerEmail } from '#lib/server/wallet-billing.ts';

export const prerender = false;

/**
 * Attribute a new sign-up to a referral code. Called by the signup page
 * right after account creation: the session email wins when present; the
 * body email is accepted pre-verification (attribution alone moves no
 * money — commissions only ever credit on real, authenticated payments).
 */
export const POST: RequestHandler = async (event) => {
  const body = (await event.request.json().catch(() => ({}))) as { code?: string; email?: string };
  const code = (body.code ?? '').trim().toUpperCase();
  if (!isValidReferralCode(code)) {
    return json({ ok: false, error: 'That referral code does not look valid.' }, { status: 400 });
  }
  const sessionEmail = await viewerEmail(event);
  const email = sessionEmail ?? (body.email ?? '').trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return json({ ok: false, error: 'Sign up first, then the referral link attaches to your account.' }, { status: 401 });
  }
  const captured = await captureReferral(event.platform, code, email);
  return json({ ok: captured });
};
