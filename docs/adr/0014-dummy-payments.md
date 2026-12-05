# ADR 0014: Development-only test checkout on top of the sandbox provider

Status: accepted (2026-11-24)

## Context
The customer purchase flow (packages → order → checkout → verified webhook → coins → wallet history)
must be testable end to end, including failure, cancellation, late webhooks and duplicate webhooks,
without moving money and without a real provider. Step 14 already has a provider abstraction, the
`SandboxPaymentProvider` (HMAC-signed events, freshness window), idempotent event processing and an
admin-only sandbox simulator. Real payments stay disabled until the compliance review (ADR 0009).

## Decision
- **No new provider and no new credit path.** `POST /api/payments/orders/:orderId/test-checkout` lets a
  customer ask the server to act as the sandbox provider for **their own `PENDING` sandbox order**. For
  SUCCESS and DUPLICATE_WEBHOOK it builds a `payment.captured` event from the order's stored amount and
  currency, signs it with the sandbox secret, verifies it exactly as the webhook route does and hands it
  to `processProviderEvent`. FAILED sends a signed `payment.failed`; CANCELLED cancels the order
  without an event; DELAYED sends nothing (the app shows "confirming" and polls until SUCCESS is sent
  later). The client sends only the outcome: never a package, amount or coin count (strict schema).
- **Gate.** `sandboxToolsFromEnv`: the test checkout needs `ENABLE_DUMMY_PAYMENTS=true` **and**
  `NODE_ENV !== 'production'` **and** the sandbox provider. Otherwise it answers `404
  DUMMY_PAYMENTS_DISABLED` and order views carry `testCheckout: null`. In production the admin sandbox
  simulator is refused too, even if `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION=true`.
- **Visibly test money.** Orders carry `provider: 'sandbox'`, `live: false`, `sandbox: true`; wallet
  history marks sandbox purchase entries (`reference.sandbox`); purchase journals debit
  `ASSET:PAYMENT_CLEARING:SANDBOX`, never a real provider's clearing account. The app shows "Test
  payment only. No actual money will be transferred."

## Consequences
- The whole purchase pipeline (signature verification, event log, idempotency, lots, journals) runs for
  test purchases; only the provider's network call is replaced.
- A production deployment cannot accept simulated events through either endpoint. Signed sandbox
  webhooks themselves are still accepted if someone deliberately sets `PAYMENT_PROVIDER=sandbox` and
  `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION=true` in production; that escape hatch predates this ADR and
  should be removed before launch (production blocker list).
- Test coins are real ledger rows in non-production databases. They are distinguishable by provider and
  clearing account, and they are append-only like all ledger rows.

## Alternatives considered
- *A "grant test coins" endpoint*: an unrestricted credit API, bypassing orders, lots and journals.
  Rejected.
- *A second fake provider*: duplicates the sandbox and its signature scheme. Rejected.
- *Server-side timer for delayed webhooks*: in-process timers are lost on restart and make tests
  timing-dependent; the explicit DELAYED → SUCCESS sequence models the same thing deterministically.
