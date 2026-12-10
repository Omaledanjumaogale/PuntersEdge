/**
 * E-WIN wallet billing — the CaveBettor pricing system, replicated.
 *
 * ₦1,000/week and ₦3,000/month, charged from the subscriber's E-WIN central
 * wallet through the hub bridge (quote → hold → activate), fail-closed on
 * price: checkout refuses unless the hub's quoted total matches this app's
 * price exactly. Activation writes a durable record in the blob data plane
 * (`state/wallet-billing.json`) that `membership()` honours as a fallback
 * when the Convex control plane is unreachable, so a paid member is never
 * locked out by a paused deployment. If activation writing fails after the
 * debit, the charge is refunded to the central wallet.
 */
import { createHash } from 'node:crypto';
import type { RequestEvent } from '@sveltejs/kit';
import { dataBucket } from './blob-store.ts';
import { runtimeEnv } from './cloudflare.ts';
import { walletBalance, walletConfigured, walletHold, walletQuote, walletRefund } from './ewinWallet.ts';
import { creditReferralCommission } from './referrals.ts';

export type PlanInterval = 'week' | 'month';

export const WALLET_PLANS: Record<PlanInterval, { id: string; name: string; priceNgn: number; days: number; actionKey: string }> = {
  week: { id: 'pro-weekly', name: 'PuntersEdge Pro · Weekly', priceNgn: 1000, days: 7, actionKey: 'plan.weekly' },
  month: { id: 'pro', name: 'PuntersEdge Pro · Monthly', priceNgn: 3000, days: 30, actionKey: 'plan.monthly' }
};

export interface WalletSubscriptionRecord {
  email: string;
  planId: string;
  planName: string;
  interval: PlanInterval;
  priceNgn: number;
  status: 'active' | 'expired';
  startedAt: number;
  expiresAt: number;
  source: 'ewin-wallet';
  receipt?: string;
  updatedAt: number;
}

const BILLING_KEY = 'state/wallet-billing.json';
type BillingBook = Record<string, WalletSubscriptionRecord>;

const memoryBook: { book: BillingBook } = { book: {} };

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32);
}

async function readBook(platform: App.Platform | undefined): Promise<BillingBook> {
  const bucket = dataBucket(platform);
  if (bucket) {
    try {
      const object = await bucket.get(BILLING_KEY);
      if (object) {
        const text = await new Response(object.body as BodyInit).text();
        const parsed = JSON.parse(text) as BillingBook;
        memoryBook.book = parsed;
        return parsed;
      }
    } catch {
      /* fall through to the in-process book */
    }
  }
  return memoryBook.book;
}

async function writeBook(platform: App.Platform | undefined, book: BillingBook): Promise<void> {
  memoryBook.book = book;
  const bucket = dataBucket(platform);
  if (!bucket) return;
  await bucket.put(BILLING_KEY, new TextEncoder().encode(JSON.stringify(book)).buffer as ArrayBuffer, {
    httpMetadata: { contentType: 'application/json' }
  });
}

export async function readWalletSubscription(
  platform: App.Platform | undefined,
  email: string
): Promise<WalletSubscriptionRecord | null> {
  const book = await readBook(platform);
  const record = book[emailHash(email)] ?? null;
  if (!record) return null;
  if (record.status === 'active' && record.expiresAt <= Date.now()) {
    return { ...record, status: 'expired' };
  }
  return record;
}

export async function grantWalletSubscription(
  platform: App.Platform | undefined,
  email: string,
  interval: PlanInterval,
  receipt?: string
): Promise<WalletSubscriptionRecord> {
  const plan = WALLET_PLANS[interval];
  const now = Date.now();
  const book = await readBook(platform);
  const previous = book[emailHash(email)];
  const previousActive = previous && previous.status === 'active' && previous.expiresAt > now;
  const record: WalletSubscriptionRecord = {
    email: email.trim().toLowerCase(),
    planId: plan.id,
    planName: plan.name,
    interval,
    priceNgn: plan.priceNgn,
    status: 'active',
    startedAt: previousActive ? previous.startedAt : now,
    expiresAt: (previousActive ? previous.expiresAt : now) + plan.days * 86_400_000,
    source: 'ewin-wallet',
    receipt,
    updatedAt: now
  };
  book[emailHash(email)] = record;
  await writeBook(platform, book);
  return record;
}

export interface WalletCheckoutOutcome {
  ok: boolean;
  stage: 'quote' | 'hold' | 'activated';
  message: string;
  subscription?: WalletSubscriptionRecord;
  guidance?: string[];
}

function walletGuidance(reason?: string): string[] {
  if (reason === 'not_configured') {
    return [
      'Set EWIN_CONVEX_SITE_URL and EWIN_WALLET_KEY_PUNTERSEDGE on this app.',
      'Register the matching key on the E-WIN hub for the puntersedge platform.'
    ];
  }
  return [
    'Open the E-WIN central app and link your account to PuntersEdge (platform link).',
    'Endorse the Naira wallet agreement in your E-WIN wallet, if you have not yet.',
    'Make sure the wallet balance covers the plan price.'
  ];
}

export async function checkoutWithWallet(
  platform: App.Platform | undefined,
  input: { email: string; interval: PlanInterval }
): Promise<WalletCheckoutOutcome> {
  const plan = WALLET_PLANS[input.interval];
  const expectedKobo = plan.priceNgn * 100;

  const quote = await walletQuote(platform, input.email, plan.actionKey);
  if (!quote.ok) {
    return { ok: false, stage: 'quote', message: quote.message ?? 'The central wallet could not price this plan.', guidance: walletGuidance(quote.reason) };
  }
  const totalKobo = quote.data?.totalKobo;
  if (typeof totalKobo !== 'number' || totalKobo !== expectedKobo) {
    return {
      ok: false,
      stage: 'quote',
      message: `The hub priced ${plan.name} at ${totalKobo ? `₦${(totalKobo / 100).toLocaleString()}` : 'an unknown amount'}, but PuntersEdge sells it at ₦${plan.priceNgn.toLocaleString()}. The hub catalogue needs the ${plan.actionKey} action updated to ${expectedKobo} kobo before checkout can proceed.`
    };
  }
  const quoteId = quote.data?.quoteId;
  if (!quoteId) return { ok: false, stage: 'quote', message: 'The hub returned no quote id.' };

  const hold = await walletHold(platform, input.email, String(quoteId));
  if (!hold.ok) {
    return { ok: false, stage: 'hold', message: hold.message ?? 'The wallet debit failed.', guidance: walletGuidance(hold.reason) };
  }

  try {
    const record = await grantWalletSubscription(platform, input.email, input.interval, String(quoteId));
    // 25% lifetime referral commission to the payer's referrer — credited on
    // every successful downline payment, idempotent per receipt, and never
    // allowed to fail a checkout that has already been paid for.
    try {
      await creditReferralCommission(platform, input.email, expectedKobo, String(quoteId), plan.id);
    } catch {
      /* commission is best-effort; the paid activation above stands */
    }
    return {
      ok: true,
      stage: 'activated',
      message: `${plan.name} activated — ₦${plan.priceNgn.toLocaleString()} deducted from the E-WIN central wallet.`,
      subscription: record
    };
  } catch (error) {
    await walletRefund(platform, input.email, String(quoteId));
    return {
      ok: false,
      stage: 'hold',
      message: `Activation failed after the wallet debit (${error instanceof Error ? error.message : 'unknown error'}); the charge was refunded to the central wallet.`
    };
  }
}

/**
 * The signed-in viewer's email, resolved through the better-auth session
 * the same way `membership()` resolves its Convex token. Returns null when
 * signed out or the session service cannot be reached.
 */
export async function viewerEmail(event: RequestEvent): Promise<string | null> {
  const env = runtimeEnv(event.platform) as Record<string, string | undefined>;
  const site = env.PUBLIC_CONVEX_SITE_URL || import.meta.env.PUBLIC_CONVEX_SITE_URL;
  const cookie = event.request.headers.get('cookie');
  if (!site || !cookie) return null;
  try {
    const res = await event.fetch(`${site}/api/auth/get-session`, {
      headers: {
        cookie,
        'x-better-auth-forwarded-host': event.url.host,
        'x-better-auth-forwarded-proto': event.url.protocol.slice(0, -1)
      },
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { user?: { email?: string }; session?: unknown } | null;
    const email = body?.user?.email?.trim().toLowerCase();
    return email || null;
  } catch {
    return null;
  }
}
