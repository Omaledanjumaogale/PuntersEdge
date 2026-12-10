/**
 * E-WIN central wallet client — PuntersEdge platform.
 *
 * Identical bridge contract to CaveBettor's (hub `POST /wallet/v1`,
 * HMAC-SHA256 signature over `${timestamp}.${body}`), with this platform's
 * own key and platformId. The hub must register the matching key for the
 * `puntersedge` platform and price `plan.weekly` (100000 kobo) /
 * `plan.monthly` (300000 kobo) in its catalogue; checkout is fail-closed
 * until the quoted total matches exactly.
 */
import { runtimeEnv } from './cloudflare.ts';

export type WalletOperation = 'heartbeat' | 'balance' | 'quote' | 'hold' | 'release' | 'refund';

export interface WalletResult<T = Record<string, unknown>> {
  ok: boolean;
  operation: WalletOperation;
  reason?: 'not_configured' | 'bridge_rejected' | 'unavailable';
  message?: string;
  data?: T;
}

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function walletSiteUrl(platform?: App.Platform): string {
  const env = runtimeEnv(platform) as Record<string, string | undefined>;
  return (env.EWIN_CONVEX_SITE_URL || '').replace(/\/$/, '');
}

export function walletKey(platform?: App.Platform): string {
  const env = runtimeEnv(platform) as Record<string, string | undefined>;
  return env.EWIN_WALLET_KEY_PUNTERSEDGE || '';
}

export function walletConfigured(platform?: App.Platform): boolean {
  return Boolean(walletSiteUrl(platform) && walletKey(platform));
}

async function sign(platform: App.Platform | undefined, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(walletKey(platform)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${body}`));
  return toHex(new Uint8Array(mac));
}

export async function walletCall(
  platform: App.Platform | undefined,
  operation: WalletOperation,
  subject: string,
  args: Partial<{ key: string; actionKey: string; quoteId: string; resultId: string }> = {}
): Promise<WalletResult> {
  if (!walletConfigured(platform)) {
    return {
      ok: false,
      operation,
      reason: 'not_configured',
      message: 'The E-WIN wallet bridge is not configured for PuntersEdge yet (EWIN_WALLET_KEY_PUNTERSEDGE + EWIN_CONVEX_SITE_URL).'
    };
  }
  const payload: Record<string, unknown> = { version: 1, platformId: 'puntersedge', subject, operation, ...args };
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  try {
    const signature = await sign(platform, timestamp, body);
    const res = await fetch(`${walletSiteUrl(platform)}/wallet/v1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ewin-timestamp': timestamp, 'x-ewin-signature': signature },
      body,
      signal: AbortSignal.timeout(15_000)
    });
    if (!res.ok) {
      const unauthorised = res.status === 401;
      const rejected = res.status === 400;
      return {
        ok: false,
        operation,
        reason: rejected ? 'bridge_rejected' : 'unavailable',
        message: unauthorised
          ? 'The wallet bridge rejected this platform signature — the EWIN_WALLET_KEY_PUNTERSEDGE secret on the hub does not match this app.'
          : rejected
            ? 'The E-WIN central wallet declined the request. Link this account to PuntersEdge in the E-WIN app, endorse the Naira wallet agreement, and make sure the balance covers the plan.'
            : `The E-WIN wallet bridge is unavailable (HTTP ${res.status}).`
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: true, operation, data };
  } catch (error) {
    return {
      ok: false,
      operation,
      reason: 'unavailable',
      message: error instanceof Error ? error.message : 'Wallet bridge call failed.'
    };
  }
}

export interface WalletBalance {
  availableKobo: number;
  currency: string;
  limitKobo?: number;
}

export async function walletBalance(platform: App.Platform | undefined, subject: string): Promise<WalletResult<WalletBalance>> {
  return (await walletCall(platform, 'balance', subject, { key: `balance:${subject.slice(0, 80)}` })) as unknown as WalletResult<WalletBalance>;
}

export interface WalletQuote {
  quoteId: string;
  platformFeeKobo: number;
  serviceFeeKobo: number;
  totalKobo: number;
  balanceKobo: number;
  balanceAfterKobo: number;
  expiresAt: number;
  actionKey: string;
}

export async function walletQuote(
  platform: App.Platform | undefined,
  subject: string,
  actionKey: string
): Promise<WalletResult<WalletQuote>> {
  const key = `quote:${subject.slice(0, 60)}:${actionKey}:${Math.floor(Date.now() / 60_000)}`;
  return (await walletCall(platform, 'quote', subject, { key, actionKey })) as unknown as WalletResult<WalletQuote>;
}

export async function walletHold(platform: App.Platform | undefined, subject: string, quoteId: string): Promise<WalletResult> {
  return walletCall(platform, 'hold', subject, { key: `hold:${subject.slice(0, 60)}:${quoteId}`, quoteId });
}

export async function walletRefund(platform: App.Platform | undefined, subject: string, quoteId: string): Promise<WalletResult> {
  return walletCall(platform, 'refund', subject, { key: `refund:${subject.slice(0, 60)}:${quoteId}`, quoteId });
}
