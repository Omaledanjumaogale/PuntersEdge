import { describe, it, expect } from 'vitest';
import {
  referralCode,
  isValidReferralCode,
  captureReferral,
  creditReferralCommission,
  referralSummary,
  requestPayout,
  REFERRAL_RATE
} from '../../src/lib/server/referrals.ts';

// No blob bucket bound in tests: storage falls back to the in-process book,
// which is also the local-dev behaviour of the module.
const platform = undefined;

describe('referral codes', () => {
  it('derives a stable PE code from the account email', async () => {
    const a = referralCode('Owner@Example.test');
    const b = referralCode('owner@example.test');
    expect(a).toBe(b);
    expect(a).toMatch(/^PE-[A-Z2-9]{8}$/);
    expect(isValidReferralCode(a)).toBe(true);
    expect(isValidReferralCode('CB-ABCDEFGH')).toBe(false);
    expect(isValidReferralCode('PE-123')).toBe(false);
  });
});

describe('referral capture and commission', () => {
  it('credits 25% of every downline payment, idempotently per receipt', async () => {
    const owner = 'ref-owner@example.test';
    const code = referralCode(owner);
    await referralSummary(platform, owner, 'https://puntersedge.example.test');

    expect(await captureReferral(platform, code, 'downline@example.test')).toBe(true);
    // Idempotent re-capture and self-referral refusal.
    expect(await captureReferral(platform, code, 'downline@example.test')).toBe(true);
    expect(await captureReferral(platform, code, owner)).toBe(false);
    expect(await captureReferral(platform, 'PE-ZZZZZZZZ', 'other@example.test')).toBe(false);

    const first = await creditReferralCommission(platform, 'downline@example.test', 300_000, 'receipt-1', 'pro');
    expect(first).toMatchObject({ credited: true, referrer: owner, amountKobo: 75_000 });
    const again = await creditReferralCommission(platform, 'downline@example.test', 300_000, 'receipt-1', 'pro');
    expect(again.credited).toBe(false);
    const second = await creditReferralCommission(platform, 'downline@example.test', 100_000, 'receipt-2', 'pro-weekly');
    expect(second.amountKobo).toBe(25_000);

    const summary = await referralSummary(platform, owner, 'https://puntersedge.example.test');
    expect(summary.code).toBe(code);
    expect(summary.ratePct).toBe(REFERRAL_RATE * 100);
    expect(summary.downlineCount).toBe(1);
    expect(summary.balanceKobo).toBe(100_000);
    expect(summary.lifetimeKobo).toBe(100_000);
    expect(summary.entries).toHaveLength(2);
  });

  it('pays out at the ₦1,000 minimum and zeroes the available balance', async () => {
    const owner = 'ref-owner@example.test';
    const small = await requestPayout(platform, 'nobody@example.test');
    expect(small.ok).toBe(false);

    const paid = await requestPayout(platform, owner);
    expect(paid).toMatchObject({ ok: true, amountKobo: 100_000 });
    const summary = await referralSummary(platform, owner, 'https://puntersedge.example.test');
    expect(summary.balanceKobo).toBe(0);
    expect(summary.lifetimeKobo).toBe(100_000);
  });

  it('does not credit payments from accounts with no referrer', async () => {
    const result = await creditReferralCommission(platform, 'organic@example.test', 300_000, 'receipt-x');
    expect(result.credited).toBe(false);
  });
});
