# ADR 0011: Call billing from verified overlap, one coin hold per started minute

Status: accepted (2026-11-24)

## Context
Paid calls charge one interval (60 s by default, snapshotted per call) per started interval of time
both participants were connected. Only LiveKit's verified events may count. The Step 14 wallet is the
only coin authority (lots, paid before bonus, holds) and its policies must not change. Hosts earn INR
paise; free qualification calls charge and pay nothing.

## Decision
- **Connected time** = overlap of host and customer intervals rebuilt from verified LiveKit
  `participant_joined`/`participant_left` events, using the existing qualification rules
  (`eligibleSeconds`): idempotent by LiveKit event id, order-independent, invalid sequences rejected,
  clipped to the call window. Ringing, waiting, one-sided and disconnected time never count.
- **Holds**: one `CoinHold` per interval (`call:<id>:m<k>`). Interval 1 is held at request time, before
  the host is rung; while a call runs, interval k+1 is held as soon as k is charged. If it cannot be
  held, the customer gets a low-balance notice and the call ends when connected time reaches the last
  covered interval (`billingCutoffSeconds`).
- **Charging**: interval k is captured (`captureHold`) as soon as connected time enters it. Each capture
  writes a `CallCharge` row (unique per call and interval) and one journal, in one transaction with
  the call row locked. Late billing (worker down) reserves and captures on the spot if the wallet can;
  otherwise it stops and flags `UNCOVERED_TIME`.
- **Settlement** happens once per call (`settledAt` under the row lock): remaining started intervals are
  charged, unused holds released, one `HostEarning` written (unique per call). Free calls are settled by
  the existing `settleQualificationCall`. Repeats (jobs, sweep, webhooks) change nothing.
- **Accounting per interval** (paise, balanced, checked by the deferred database trigger):
  Dr customer coin liability at what the customer actually paid for the paid coins consumed (per-lot
  cumulative rounding), Cr host earnings payable (host share of `coins × coinValuePaise` at the
  call's snapshot), and the difference to platform revenue (Cr) or, when bonus coins fund the host's
  share, to a bonus-coin subsidy expense (Dr). **Hosts earn on every coin spent** (owner decision,
  2026-11-24).
- **No more free calls after qualification**: a host whose qualification is complete but whose
  monetization is not ACTIVE gets `HOST_AWAITING_MONETIZATION` from call eligibility.

## Consequences
- A customer can never be charged for an interval that was not held first, or go below zero.
- Billing granularity is the sweep/webhook cadence (seconds); the low-balance cutoff can overrun by
  that much, which the platform absorbs (only covered intervals are charged).
- A partial refund's rounding (ADR 0010 reverses `ceil` coins) leaves at most a few paise in the
  liability account per refunded lot; reconciliation can sweep it to revenue later.
