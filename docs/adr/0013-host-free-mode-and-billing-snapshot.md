# ADR 0013: Host Free Mode as a third billing mode, decided inside the call-creating transaction

Status: accepted (2026-11-24)

## Context
Monetized hosts want to switch charging off ("Accept paid calls") and talk to customers for free. Until
now a call's billing mode came only from monetization: `FREE_QUALIFICATION` before activation, `PAID`
after. Qualification counts only `FREE_QUALIFICATION` calls, and a monetized host's free calls must
not count toward it. The setting can change at any moment, including while a customer is placing a call
or while a call is running. The server, not the app, must decide whether a call is free.

## Decision
- **Third billing mode** `FREE_HOST_MODE` on `CallSession.billingMode` (Prisma 8 stores the enum as text
  with a CHECK constraint; the migration widens the constraint and touches no rows). Free Mode calls
  charge nothing, earn nothing, write no journals and never count toward qualification. Settlement
  records only their verified connected time. One rule, `billingModeFor(monetizationStatus,
  acceptPaidCalls)`, is used by eligibility, discovery and call creation.
- **Setting** `HostAvailability.acceptPaidCalls Boolean @default(true)`, next to the host's other call
  settings. Only `PATCH /api/hosts/me/call-preferences` changes it: approved host in good standing,
  monetization `ACTIVE`. Nobody can change it before activation, so every newly monetized host starts
  with paid calls on. A suspended host can neither change it nor receive calls.
- **Snapshot at creation, atomically.** The eligibility preflight runs before the call transaction, so
  its view can be stale. Inside the transaction that inserts the call, `readBillingPreference` reads the
  setting and the monetization status `FOR SHARE`; the preference update holds `FOR NO KEY UPDATE`
  on the same row, and admin monetization decisions lock the monetization row. The two serialize: the
  call is created with the committed value at that instant. If monetization changed since the preflight,
  the request is refused (`HOST_STATUS_CHANGED`) and the app re-checks.
- **No surprise charges.** The app sends `expectedBillingMode` (what it showed the customer). A
  different server decision fails with `409 BILLING_MODE_CHANGED` and creates nothing, so a customer
  shown FREE is never charged and a customer shown a rate never gets a different classification.
- **Audit.** The `REQUESTED` call event records `billingMode`, `hostAcceptPaidCalls`,
  `monetizationStatus`, the snapshotted rate and the pricing version. Preference changes are logged.
  Existing calls and historical classifications are never rewritten.

## Consequences
- Switching mid-call has no effect on that call in either direction; the next call uses the new value.
- Discovery shows Free Mode hosts as callable with zero rates; the preflight answers `free: true` and no
  balance check.
- The extra share lock costs one indexed read per call request. It blocks a preference change only for
  the length of one call-creating transaction.

## Alternatives considered
- *A separate boolean on CallSession* (`hostFreeMode`): two columns would together encode one fact, and
  every billing and qualification check would need both. Rejected.
- *Reuse `FREE_QUALIFICATION`*: Free Mode calls would count toward qualification. Rejected.
- *Decide in the preflight only*: a concurrent change could produce a call whose mode matches neither
  the old nor the new setting at commit time, and the test of this would be timing-dependent. Rejected.
