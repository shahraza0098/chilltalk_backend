# ADR 0010: Refunds only for unspent paid coins, reversed up front

Status: accepted, policy subject to product and legal sign-off (2026-11-23)

## Context
A refund returns real money, so the coins bought with it must not remain spendable. Coins may already
be spent or held for a call. Provider refunds can be slow, can fail, and the request itself can time
out without our knowing whether it arrived.

## Decision
- **Admin-initiated only** (`POST /api/admin/payments/orders/:orderId/refunds`) with amount, reason
  and idempotency key; audited (`REFUND_REQUESTED`).
- **Refundable amount** = the smaller of what is left to refund on the order (paid − refunded −
  refunds in flight) and the value of the purchase's unspent paid coins
  (`floor(unspentPaidCoins × amountPaise / paidCoins)`). Coins already spent are never refunded
  through this path; a goodwill refund beyond that is a separate decision.
- **Coins reversed at request time**: `ceil(amount × paidCoins / amountPaise)` paid coins, plus the
  same share of the purchase's bonus coins as far as they remain, from that purchase's own lots, as
  `REVERSAL` entries. Held coins cannot be reversed (the request is refused).
- **Completion only on provider confirmation**: the refund is `PROCESSING` after the provider accepts
  it and `SUCCEEDED` only on a verified `refund.processed` event (or reconciliation). Only then is the
  refund journal posted (Dr customer coin liability, Cr provider clearing) and the order marked
  `PARTIALLY_REFUNDED`/`REFUNDED`.
- **Failure**: on a verified `refund.failed`, the reversed coins are returned to the same lots
  (compensating `REVERSAL` entries) and the refund is `FAILED`.
- **Unknown outcome**: if the provider call errors or times out, the refund stays `REQUESTED` (not
  failed, coins stay reversed) and reconciliation resubmits it with the same idempotency key.
- **Conflicts** (success after failure, failure after success) are recorded as event errors for a
  person to resolve; nothing is silently changed.

## Consequences
- A customer cannot spend coins while their refund is pending.
- Duplicate refunds are prevented by the idempotency key, the order row lock and the refundable cap.
- Store-billed purchases (if adopted, ADR 0009) have store-managed refunds that will arrive as events.
