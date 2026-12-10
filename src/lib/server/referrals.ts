/**
 * Referral (downline) engine — the CaveBettor system, replicated.
 *
 * Every PuntersEdge account carries a unique referral code. When a user's
 * downline signs up through that code and pays on this platform (E-WIN
 * wallet checkout), 25% of every naira paid is credited — continuously, on
 * every payment — into the referrer's earnings wallet. Idempotent per
 * receipt, so retries never double-pay.
 *
 * Storage is the blob data plane (same as wallet billing), one document per
 * concern under `state/referrals/`, keyed by hashed email:
 *   state/referrals/by-code/<code>.json       { code, owner, downline[] }
 *   state/referrals/by-email/<hash>.json      { referredBy, joinedAt }
 *   state/referrals/wallet/<hash>.json        { balanceKobo, lifetimeKobo }
 *   state/referrals/ledger/<hash>.json        { entries[], lifetimeKobo }
 *   state/referrals/payouts/<hash>.json       { requests[] }
 * Payouts are request-based to the referrer's E-WIN central wallet (₦1,000
 * minimum), exactly as on CaveBettor.
 */
import { createHash } from 'node:crypto';
import { dataBucket } from './blob-store.ts';

export const REFERRAL_RATE = 0.25;
export const REFERRAL_CODE_PREFIX = 'PE-';

export interface DownlineEntry {
  email: string;
  joinedAt: string;
}

export interface ReferralCodeDoc {
  code: string;
  owner: string;
  createdAt: string;
  downline: DownlineEntry[];
}

export interface ReferralLedgerEntry {
  at: string;
  from: string;
  amountKobo: number;
  receipt: string;
  planId?: string;
}

export interface ReferralWallet {
  balanceKobo: number;
  lifetimeKobo: number;
  updatedAt: string;
}

export interface ReferralLedgerDoc {
  entries: ReferralLedgerEntry[];
  lifetimeKobo: number;
}

export interface PayoutRequest {
  at: string;
  amountKobo: number;
  status: 'requested' | 'paid';
}

const emailKey = (email: string) => email.trim().toLowerCase();
const emailHash = (email: string) =>
  createHash('sha256').update(emailKey(email)).digest('hex').slice(0, 32);

/** In-process fallback when no blob bucket is bound (local dev / tests). */
const memoryDocs = new Map<string, unknown>();

async function readDoc<T>(platform: App.Platform | undefined, key: string): Promise<T | null> {
  const bucket = dataBucket(platform);
  if (bucket) {
    try {
      const object = await bucket.get(key);
      if (object) {
        const text = await new Response(object.body as BodyInit).text();
        const parsed = JSON.parse(text) as T;
        memoryDocs.set(key, parsed);
        return parsed;
      }
    } catch {
      /* fall through to memory */
    }
  }
  return (memoryDocs.get(key) as T | undefined) ?? null;
}

async function writeDoc(
  platform: App.Platform | undefined,
  key: string,
  value: unknown
): Promise<void> {
  memoryDocs.set(key, value);
  const bucket = dataBucket(platform);
  if (!bucket) return;
  await bucket.put(key, new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer, {
    httpMetadata: { contentType: 'application/json' }
  });
}

/**
 * Unique, stable referral code for an account, derived from the account
 * email so it survives sessions and matches CaveBettor's derivation scheme.
 */
export function referralCode(email: string): string {
  const digest = createHash('sha256').update(emailKey(email)).digest('hex');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 confusables
  let code = REFERRAL_CODE_PREFIX;
  for (let i = 0; i < 8; i += 1) {
    code += alphabet[parseInt(digest[i] + digest[i + 8], 16) % alphabet.length];
  }
  return code;
}

export function isValidReferralCode(raw: string): boolean {
  return /^PE-[A-Z2-9]{8}$/.test((raw || '').trim().toUpperCase());
}

const codeKey = (code: string) => `state/referrals/by-code/${code}.json`;
const byEmailKey = (email: string) => `state/referrals/by-email/${emailHash(email)}.json`;
const walletKey = (email: string) => `state/referrals/wallet/${emailHash(email)}.json`;
const ledgerKey = (email: string) => `state/referrals/ledger/${emailHash(email)}.json`;
const payoutsKey = (email: string) => `state/referrals/payouts/${emailHash(email)}.json`;

/** Register a downline member under a referral code. Idempotent. */
export async function captureReferral(
  platform: App.Platform | undefined,
  codeRaw: string,
  newEmail: string
): Promise<boolean> {
  const code = (codeRaw || '').trim().toUpperCase();
  const email = emailKey(newEmail);
  if (!isValidReferralCode(code) || !email) return false;

  const ownerDoc = await readDoc<ReferralCodeDoc>(platform, codeKey(code));
  if (!ownerDoc) return false;
  if (emailKey(ownerDoc.owner) === email) return false; // no self-referral

  if (!ownerDoc.downline.some((entry) => entry.email === email)) {
    ownerDoc.downline.push({ email, joinedAt: new Date().toISOString() });
    await writeDoc(platform, codeKey(code), ownerDoc);
  }
  const existing = await readDoc<{ referredBy: string }>(platform, byEmailKey(email));
  if (!existing) {
    await writeDoc(platform, byEmailKey(email), {
      referredBy: code,
      joinedAt: new Date().toISOString()
    });
  }
  return true;
}

export async function referrerOf(platform: App.Platform | undefined, email: string): Promise<string | null> {
  const doc = await readDoc<{ referredBy: string }>(platform, byEmailKey(email));
  return doc?.referredBy ?? null;
}

/**
 * Credit 25% of a successful payment to the payer's referrer. Idempotent
 * per receipt. Best-effort by contract: callers must not fail a completed
 * checkout because a commission write hiccuped.
 */
export async function creditReferralCommission(
  platform: App.Platform | undefined,
  payerEmail: string,
  amountKoboPaid: number,
  receipt: string,
  planId?: string
): Promise<{ credited: boolean; referrer?: string; amountKobo?: number }> {
  if (!Number.isFinite(amountKoboPaid) || amountKoboPaid <= 0) return { credited: false };
  const payer = emailKey(payerEmail);
  const code = await referrerOf(platform, payer);
  if (!code) return { credited: false };

  const ownerDoc = await readDoc<ReferralCodeDoc>(platform, codeKey(code));
  if (!ownerDoc) return { credited: false };
  const owner = emailKey(ownerDoc.owner);

  const commissionKobo = Math.round(amountKoboPaid * REFERRAL_RATE);
  if (commissionKobo <= 0) return { credited: false, referrer: owner };

  const ledger =
    (await readDoc<ReferralLedgerDoc>(platform, ledgerKey(owner))) ?? { entries: [], lifetimeKobo: 0 };
  if (ledger.entries.some((entry) => entry.receipt === receipt && entry.from === payer)) {
    return { credited: false, referrer: owner };
  }

  const at = new Date().toISOString();
  ledger.entries.push({ at, from: payer, amountKobo: commissionKobo, receipt, planId });
  if (ledger.entries.length > 500) ledger.entries = ledger.entries.slice(-500);
  ledger.lifetimeKobo += commissionKobo;
  await writeDoc(platform, ledgerKey(owner), ledger);

  const wallet =
    (await readDoc<ReferralWallet>(platform, walletKey(owner))) ?? {
      balanceKobo: 0,
      lifetimeKobo: 0,
      updatedAt: at
    };
  wallet.balanceKobo += commissionKobo;
  wallet.lifetimeKobo += commissionKobo;
  wallet.updatedAt = at;
  await writeDoc(platform, walletKey(owner), wallet);

  return { credited: true, referrer: owner, amountKobo: commissionKobo };
}

export interface ReferralSummary {
  code: string;
  link: string;
  ratePct: number;
  balanceKobo: number;
  lifetimeKobo: number;
  downlineCount: number;
  downline: DownlineEntry[];
  entries: ReferralLedgerEntry[];
}

/** The earnings card a signed-in user sees on their account page. */
export async function referralSummary(
  platform: App.Platform | undefined,
  email: string,
  origin: string
): Promise<ReferralSummary> {
  const owner = emailKey(email);
  const code = referralCode(owner);

  let ownerDoc = await readDoc<ReferralCodeDoc>(platform, codeKey(code));
  if (!ownerDoc) {
    ownerDoc = { code, owner, createdAt: new Date().toISOString(), downline: [] };
    await writeDoc(platform, codeKey(code), ownerDoc);
  }

  const [wallet, ledger] = await Promise.all([
    readDoc<ReferralWallet>(platform, walletKey(owner)),
    readDoc<ReferralLedgerDoc>(platform, ledgerKey(owner))
  ]);

  return {
    code,
    link: `${origin}/signup?ref=${code}`,
    ratePct: REFERRAL_RATE * 100,
    balanceKobo: wallet?.balanceKobo ?? 0,
    lifetimeKobo: Math.max(ledger?.lifetimeKobo ?? 0, wallet?.lifetimeKobo ?? 0),
    downlineCount: ownerDoc.downline.length,
    downline: [...ownerDoc.downline].sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)),
    entries: (ledger?.entries ?? []).slice(-20).reverse()
  };
}

/** Request a payout of the current balance to the E-WIN central wallet. */
export async function requestPayout(
  platform: App.Platform | undefined,
  email: string
): Promise<{ ok: boolean; amountKobo?: number; error?: string }> {
  const owner = emailKey(email);
  const wallet = await readDoc<ReferralWallet>(platform, walletKey(owner));
  if (!wallet || wallet.balanceKobo <= 0) {
    return { ok: false, error: 'No referral balance to pay out yet.' };
  }
  const minimumKobo = 100_000; // ₦1,000 minimum, as on CaveBettor
  if (wallet.balanceKobo < minimumKobo) {
    return {
      ok: false,
      error: `Payouts start at ₦${(minimumKobo / 100).toLocaleString()} — keep earning.`
    };
  }
  const amountKobo = wallet.balanceKobo;
  const at = new Date().toISOString();
  const doc =
    (await readDoc<{ requests: PayoutRequest[] }>(platform, payoutsKey(owner))) ?? { requests: [] };
  doc.requests.push({ at, amountKobo, status: 'requested' });
  if (doc.requests.length > 100) doc.requests = doc.requests.slice(-100);
  await writeDoc(platform, payoutsKey(owner), doc);

  wallet.balanceKobo = 0;
  wallet.updatedAt = at;
  await writeDoc(platform, walletKey(owner), wallet);
  return { ok: true, amountKobo };
}
