# ADR 0008: Payment provider abstraction, webhook security and sandbox

Status: accepted (2026-11-23)

## Context
No payment provider has been selected or approved, and real payments must not be enabled before the
compliance review (ADR 0009). The flow must still be complete and testable, and a real provider must
plug in without redesign.

## Decision
- `PaymentProvider` (`src/server/payments/payment-provider.ts`): `createOrder`, `checkout` (public
  parameters only), `verifyWebhook` (raw body + headers), `createRefund` (with our refund id as the
  idempotency key), `fetchOrder`, `fetchRefund`, and a `live` flag.
- **Only `SandboxPaymentProvider` exists.** It moves no money and calls nothing external. Payments and
  refunds complete only when a correctly signed sandbox event arrives (the admin simulator or tests).
  It is refused when `NODE_ENV=production` unless `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION=true`.
  Configuration: `PAYMENT_PROVIDER=sandbox`, `SANDBOX_PAYMENT_WEBHOOK_SECRET` (32+ characters). With
  nothing configured, purchases and refunds answer `503 PAYMENTS_DISABLED`.
- **Coins are credited only from authoritative confirmation**: a verified webhook, or the provider's
  API during reconciliation. The app's checkout callback is never trusted; there is no customer
  endpoint that credits coins.
- **Webhook security** (`POST /api/webhooks/payments/:provider`):
  - the signature is verified over the exact raw bytes (HMAC-SHA256 over `timestamp.body` for the
    sandbox; the real provider's own scheme later), compared in constant time;
  - events outside a 5-minute freshness window are refused (replay);
  - bodies over 64 KB are refused; nothing is stored for a bad signature;
  - each `(provider, event id)` is processed once: the event row and its effects commit in one
    transaction (unique key), so duplicates and replays change nothing;
  - amount, currency, provider and payment id are checked against the order; a mismatch is recorded
    with the reason and not credited;
  - an event for an order or refund not known yet is not stored and answered 503, so the provider retries;
  - out-of-order events: a failure after success is ignored; a capture after failure or expiry is
    still credited (the money was taken); a second payment for an already credited order is flagged.
- **Stored event payloads are normalized** (ids, amounts, status), never the raw provider body, which
  can contain payer contact details. No card data or provider secrets are stored or logged.
- **Reconciliation** (`POST /api/admin/payments/reconcile`, schedulable) queries the provider for open
  orders and refunds, resubmits refunds the provider never accepted, cancels expired orders, releases
  expired holds and checks wallet integrity.

## Adding a real provider
Implement `PaymentProvider` for the approved aggregator (its order API, its webhook signature scheme
and event mapping, refunds with idempotency, status APIs), register it in `paymentProviderFromEnv`
with its own secrets, configure the webhook URL `/api/webhooks/payments/<name>`, and run the sandbox
test suite against it. App-store billing (Google Play Billing, Apple IAP) would be providers whose
"webhook" is the store's server notification plus server-side purchase verification.
