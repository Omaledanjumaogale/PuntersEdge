# E-WIN central wallet billing — operations (puntersedge)

Same pricing system as CaveBettor: **₦1,000/week · ₦3,000/month**, debited
from the subscriber's E-WIN central wallet through the hub bridge
(`POST {EWIN_CONVEX_SITE_URL}/wallet/v1`, HMAC-SHA256 over `{timestamp}.{body}`).
Checkout is fail-closed: it refuses to charge unless the hub quote matches
the app price exactly (100000 / 300000 kobo). If activation fails after the
debit, the charge is refunded automatically.

## Status (live)

- **Hub side — done.** The `puntersedge` platform is registered + verified
  on the hub bridge (`affable-dragon-883`), its signing key
  `EWIN_WALLET_KEY_PUNTERSEDGE` is set in the hub Convex env, and the
  catalogue carries `plan.weekly` (100000 kobo) and `plan.monthly`
  (300000 kobo). Signed heartbeat returns `harmonization: "verified"`.
- **App side — done.** `EWIN_CONVEX_SITE_URL` and
  `EWIN_WALLET_KEY_PUNTERSEDGE` are set on the Cloudflare Pages project
  (`puntersedge`) and the live deployment includes them.
- **Referrals — done.** 25% lifetime downline commission
  (`src/lib/server/referrals.ts`): signup `?ref=PE-…` capture, credit on
  every successful wallet payment (idempotent per receipt), account-page
  earnings card, ₦1,000-minimum payout requests to the central wallet.

## App side — structure

- Wallet client: `src/lib/server/ewinWallet.ts`
- Plans + quote → hold → activate + refunds: `src/lib/server/wallet-billing.ts`
  (activation records in the blob data plane; `membership()` honours them
  even if the Convex control plane is unreachable)
- Referral commission hooks into the successful-checkout path of
  `checkoutWithWallet` and never fails a paid activation.
- Routes: `GET/POST /api/billing/wallet`, `GET /api/referrals`,
  `POST /api/referrals/capture`, `POST /api/referrals/payout`,
  `GET /api/shared/fixtures`, `POST /api/shared/sync`.
