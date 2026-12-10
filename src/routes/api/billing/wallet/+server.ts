import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { walletBalance, walletConfigured } from '#lib/server/ewinWallet.ts';
import { WALLET_PLANS, checkoutWithWallet, readWalletSubscription, viewerEmail, type PlanInterval } from '#lib/server/wallet-billing.ts';

export const prerender = false;

/** E-WIN wallet billing state for the signed-in viewer. */
export const GET: RequestHandler = async (event) => {
  const email = await viewerEmail(event);
  if (!email) return json({ ok: false, error: 'Sign in first.' }, { status: 401 });
  const configured = walletConfigured(event.platform);
  const [subscription, balance] = await Promise.all([
    readWalletSubscription(event.platform, email).catch(() => null),
    configured ? walletBalance(event.platform, email).catch(() => null) : Promise.resolve(null)
  ]);
  return json({
    ok: true,
    walletConfigured: configured,
    plans: WALLET_PLANS,
    subscription,
    balance: balance?.ok ? balance.data : null,
    balanceError: balance?.ok ? undefined : balance?.message
  });
};

/** Charge the E-WIN central wallet and activate the chosen plan. */
export const POST: RequestHandler = async (event) => {
  const email = await viewerEmail(event);
  if (!email) return json({ ok: false, error: 'Sign in first, then pay from your E-WIN wallet.' }, { status: 401 });
  const body = (await event.request.json().catch(() => ({}))) as { interval?: PlanInterval };
  const interval: PlanInterval = body.interval === 'week' ? 'week' : 'month';
  const outcome = await checkoutWithWallet(event.platform, { email, interval });
  return json(outcome, { status: outcome.ok ? 200 : 400 });
};
