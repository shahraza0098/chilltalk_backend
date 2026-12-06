# ChillTalk backend: system design (Steps 1–15.1)

India-first marketplace for paid 1-to-1 audio and video conversations. This document covers the
whole backend as it stands after Steps 9–13 (discovery, availability and presence, pricing and call
eligibility, free-call qualification, monetization activation) and the contracts later modules
(calling, wallet, payments, earnings, payouts) must use. Decisions with real alternatives are
recorded as ADRs in [`docs/adr/`](adr/).

Related: [`admin-access.md`](admin-access.md) (admin authorization, host review, moderation),
[`kyc-malware-scanning.md`](kyc-malware-scanning.md).

## 1. Architecture

A **modular monolith** (Next.js App Router route handlers, TypeScript, Prisma ORM 8 on Supabase
Postgres, Clerk). No separate services. See [ADR 0001](adr/0001-modular-monolith.md).

Each module under `src/server/<module>/` has the same layers:

| Layer | File pattern | Responsibility |
|---|---|---|
| Route | `src/app/api/**/route.ts` | One line: re-export a handler. |
| Handlers | `*-handlers.ts` | Authenticate (Clerk session / `requireAdmin`) **before** reading input, parse input with zod, call the service, map to the JSON envelope. |
| Service | `<module>.ts` | Business rules. Pure functions of stores and a clock. |
| Store (port) | `*-store.ts` | Interface plus the Prisma implementation. Transactions, row locks. |
| Test double | `testing/in-memory-*.ts` | In-memory store that serializes transactions and rolls back on error. |
| Wiring | `*-routes.ts` | Production dependencies. |

Responses are always `{ "data": ... }` or `{ "error": { code, message, details? } }`; unexpected errors are
logged and returned as a generic 500 (`src/lib/api/response.ts`).

### Modules

| Module | Path | Owns |
|---|---|---|
| users | `src/server/users` | Clerk sync, `User` |
| hosts | `src/server/hosts` | Host application, profile, profile photos, host access rules |
| kyc | `src/server/kyc` | KYC documents, scanning, KYC review |
| host-review | `src/server/host-review` | Admin review of applications and profile changes |
| admin | `src/server/admin` | `requireAdmin`, provisioning, `AdminAuditLog`, admin CSRF origin guard, console access and paths |
| admin directory | `src/server/admin-directory` | Read-only admin views of users (masked contact details, host/KYC/monetization summary, calls) and of the audit trails (allow-listed values) |
| admin console (web UI) | `src/app/admin` | Browser client of the admin API: reads call `/api/admin/*` GET handlers in-process, writes call the routes. No business logic of its own. See [`admin-access.md`](admin-access.md#admin-console-admin) |
| **discovery** | `src/server/discovery` | Public host visibility rule, search, public profile, admin removal from discovery |
| **presence** | `src/server/presence` | Host call settings, online presence, busy reservations |
| **pricing** | `src/server/pricing` | Versioned global pricing, snapshots, commission arithmetic |
| **call-eligibility** | `src/server/call-eligibility` | "Can this customer call this host now, and how is it billed?" |
| **qualification** | `src/server/qualification` | Trusted call connection events, free-call settlement, progress |
| **monetization** | `src/server/monetization` | Monetization review requests and admin decisions |
| **finance** | `src/server/finance` | Finance store (wallet, payments, journal), double-entry accounting |
| **wallet** | `src/server/wallet` | Coin wallet primitives (credit, debit, reserve, capture, release, reversal) and wallet APIs |
| **payments** | `src/server/payments` | Coin packages, payment orders, provider abstraction, webhooks, refunds, reconciliation |

Dependencies point one way: `call-eligibility → discovery, presence, pricing, monetization`;
`monetization → qualification, discovery (standing)`; nothing depends on `call-eligibility`.

## 2. Accounts: users and hosts

- Every account is a **`User`** (customer by default). `User.role` is `CUSTOMER` or `ADMIN` and only the
  audited provisioning command changes it.
- **Host is an optional capability**: a `HostProfile` row (1:1 with `User`). A host keeps every
  customer capability. There is no "host role".
- **Good standing**: `User.status` not `SUSPENDED`/`BLOCKED` and `deletedAt` null
  (`isInGoodStanding`, `src/server/hosts/host-access.ts`). Every rule below uses it.

## 3. Independent statuses

Five statuses, each with its own owner and storage. None is derived from another, and no generic
"host status" exists.

| Status | Storage | Values | Changed by |
|---|---|---|---|
| Host application | `HostProfile.verificationStatus` + `isApproved` | NOT_SUBMITTED, PENDING, UNDER_REVIEW, APPROVED, REJECTED, RESUBMISSION_REQUIRED | Host (submit), admin (decide, reopen) |
| KYC | `HostKycApplication.status` | same enum | Host (submit), admin (decide, reopen) |
| Qualification | `HostQualification.status` + `completedSeconds` | NOT_STARTED, QUALIFYING, QUALIFICATION_COMPLETED | System only (settled calls) |
| Monetization | `HostMonetization.status` | (no row), PENDING_REVIEW, ACTIVE, REJECTED, SUSPENDED | Host (request), admin (decide) |
| Availability | `HostAvailability` (settings) + presence backend | computed: OFFLINE, ONLINE, BUSY, DISABLED | Host (settings, heartbeat), call system (busy) |

`HostQualification.status` uses the pre-existing `MonetizationStatus` enum, restricted in code to its
three qualification values; the monetization decision moved to `HostMonetization`
([ADR 0005](adr/0005-separate-monetization-decision.md)).

## 4. Host lifecycle

```
customer ──apply──> PENDING ──admin──> APPROVED (isApproved)       KYC: NOT_SUBMITTED → PENDING → APPROVED
                       │                                                (approval needs KYC APPROVED)
                       └──> REJECTED / RESUBMISSION_REQUIRED
APPROVED + KYC APPROVED + complete profile + not removed + good standing  ⇒ discoverable
discoverable + online + accepting calls + not reserved                     ⇒ available for a call
not monetized: calls are FREE_QUALIFICATION; settled seconds accumulate
completedSeconds ≥ 3600 ⇒ QUALIFICATION_COMPLETED ⇒ host may request review ⇒ PENDING_REVIEW
admin activates (all conditions re-checked) ⇒ ACTIVE ⇒ calls are PAID
```

Approving KYC never approves the application, and approving the application never activates monetization.

## 5. Discovery (Step 9)

### Visibility rule (single definition)

A host is **discoverable** only when all hold:

1. `verificationStatus = APPROVED` and `isApproved`;
2. KYC (`HostKycApplication.status`) is `APPROVED`;
3. the owner is in good standing (not suspended, blocked or deleted);
4. not removed by an admin (`discoveryHiddenAt IS NULL`);
5. the published profile is complete: bio of at least 20 characters, at least one language, an approved photo;
6. monetization is not `SUSPENDED`.

`discoveryGaps()` in `src/server/discovery/discovery-rules.ts` is the canonical rule; it also explains
to a host why they are not visible. The Postgres store applies the same predicate in SQL for lists
(it cannot page through rows filtered in JavaScript). A database check runs both against the same
fixtures to keep them equal ([ADR 0006](adr/0006-discovery-query.md)).

Only **published** content is public: `HostProfile`'s own columns, which change only through
application review or an admin-approved revision. Pending or rejected revisions are never read.

### Public data

Display name, published bio, approved photo (1-hour signed link), languages, active categories,
audio/video support, availability state, and the price or "free" mode. Never: email, phone, date of
birth, KYC data, document paths, account or application status, admin history, user ids. Ratings
are omitted: no rating module exists, so the stored averages are placeholders.

### Query

`GET /api/hosts`: `q` (display name, substring, case-insensitive), `category` (slug), `language`,
`callType` (`AUDIO`/`VIDEO`), `available=true`, `sort` (`newest` | `name`), `page` (≤ 100),
`pageSize` (≤ 50). Sorting is a closed enum mapped to fixed SQL; no field names come from the
request. One SQL statement returns the page and the total (`COUNT(*) OVER ()`), then one batched
category query, one batched presence read and one batched Storage signing call: no N+1.

Indexes: partial `host_discovery` on approved, not-removed hosts (by approval time), GIN
`host_languages`, existing unique keys on `HostKycApplication.hostId`, `HostCategory(hostId,
categoryId)`, `Category.slug`. Name search is a substring `ILIKE` over the already-filtered set; add
`pg_trgm` and a trigram index when the host count makes it necessary.

The viewer's own host profile and hosts in a block relationship with the viewer (`UserBlock`, either
direction) are excluded.

## 6. Availability and presence (Step 10)

Three separate facts ([ADR 0002](adr/0002-presence.md)):

| Fact | Source | Lifetime |
|---|---|---|
| Call settings: accepting calls, audio enabled, video enabled | `HostAvailability` (Postgres) | Durable |
| Online: a heartbeat within `HEARTBEAT_TTL_SECONDS` (90 s; clients send one every 30 s) | `PresenceService` | Expires |
| Busy: a live reservation held by a call | `PresenceService` | Expires (`reservationExpiresAt`) |

Computed state, in order: **DISABLED** (not discoverable: any visibility condition fails, including
admin removal), **BUSY** (live reservation), **ONLINE** (fresh heartbeat), **OFFLINE**.
`available = state = ONLINE ∧ acceptingCalls` (plus the call type enabled). Online never implies
callable.

- A host can set `acceptingCalls = true` only while discoverable (else `403 HOST_NOT_ELIGIBLE` with
  the gaps). If they later lose eligibility the stored preference is ignored: state is DISABLED.
- Heartbeats are accepted from approved hosts; writes within 10 s of the last are skipped.
- Expiry is evaluated at read time, so a crashed client goes OFFLINE without a cleanup job;
  `sweepStalePresence` additionally clears expired rows.

**Backend**: `PresenceService` is an interface. The current adapter stores heartbeats and
reservations in `HostPresence` (Postgres). It is correct (TTL expiry, atomic reservations) but it is
**not real-time**: it is polled, and every heartbeat is a database write. Production at scale needs
the Redis adapter (keys `presence:host:<id>` with TTL, `SET NX PX` reservations) and Socket.IO push.
Neither exists in the project yet.

### Reservation contract (for the calling module)

```ts
presence.reserve(hostId, reservationId, ttlSeconds) → { ok: true } | { ok: false, reason: 'BUSY' | 'OFFLINE' }
presence.extend(hostId, reservationId, ttlSeconds)  → boolean   // call connected / still running
presence.release(hostId, reservationId)             → boolean   // call ended (idempotent)
```

`reserve` is one conditional `UPDATE … WHERE` the host is online and no live reservation exists, so of
two concurrent call requests exactly one succeeds. `reservationId` is unique: one reservation holds
one host. Repeating `reserve` with the same id is idempotent. Reservations expire, so a crashed
call system frees the host. These are **server-side calls only**: the mobile app never reports busy
or call state, and there is no HTTP endpoint for them (the calling module runs in this process).

## 7. Pricing (Step 11)

Fully admin-controlled, global ([ADR 0003](adr/0003-versioned-global-pricing.md)).

- `PricingVersion` is append-only: `audioCoinsPerMinute`, `videoCoinsPerMinute` (integer coins),
  `coinValuePaise` (INR value of a coin, integer paise), `platformCommissionBps` (integer basis points;
  host share = `10000 - bps`, not stored), `billingIntervalSeconds`, `effectiveFrom`, `createdBy`,
  `reason`.
- Current = latest `effectiveFrom ≤ now`. A version may be scheduled (up to 90 days ahead);
  `version` and `effectiveFrom` both increase monotonically.
- Updates send `expectedLatestVersion`; the unique `version` makes concurrent updates fail with 409.
  Every version is also written to `AdminAuditLog` (`PRICING_UPDATED`).
- **No defaults in code.** Until an admin creates version 1, paid calls are ineligible
  (`PRICING_NOT_CONFIGURED`); free qualification calls do not need pricing.
- `HostPricing` (per-host, pre-existing) is not used. Per-host overrides would be admin-set and
  bounded by global limits; nothing reads that table today.

### Snapshot contract (call creation)

`snapshotPricing(version | null, callType, billingMode)` returns exactly the `CallSession` columns:
`pricingVersionId`, `ratePerMinuteCoins` (0 for free calls), `coinValuePaise`, `commissionBps`,
`billingIntervalSec`. The calling module writes them once; later pricing changes never touch an
existing call.

### Money arithmetic (for billing)

All integers (`bigint` for amounts). Per charged interval: `coins = ratePerMinuteCoins ×
billingIntervalSec / 60` (exact; intervals must divide evenly or the version is refused),
`grossPaise = coins × coinValuePaise`, `hostPaise = floor(gross × (10000 − bps) / 10000)`,
`platformPaise = gross − hostPaise`. Gross always equals host + platform. Coins and INR never mix:
customers hold coins (`CoinWallet`), hosts earn paise (`HostEarning`).

## 8. Call eligibility (Step 11)

`evaluateCallEligibility(deps, { customerUserId, hostId, callType })` returns:

```ts
{ eligible: boolean, reasons: CallIneligibleReason[],
  billingMode: 'FREE_QUALIFICATION' | 'FREE_HOST_MODE' | 'PAID' | null,
  pricing: PricingSnapshot | null,      // what the call would snapshot
  requiresBalanceCheck: boolean }       // PAID: the wallet module must still check the balance
```

Reasons (all collected, not first-only): `CUSTOMER_RESTRICTED`, `SELF_CALL`, `BLOCKED`,
`HOST_NOT_FOUND`, `HOST_NOT_DISCOVERABLE` (with the gaps), `MONETIZATION_SUSPENDED`,
`CALL_TYPE_DISABLED`, `HOST_NOT_ACCEPTING_CALLS`, `HOST_OFFLINE`, `HOST_BUSY`,
`PRICING_NOT_CONFIGURED`.

Billing mode (`billingModeFor`, Step 15.1): monetization not `ACTIVE` ⇒ `FREE_QUALIFICATION`;
`ACTIVE` with "Accept paid calls" on ⇒ `PAID`; `ACTIVE` with it off ⇒ `FREE_HOST_MODE` (see §18).
Free calls of either kind cost the customer nothing and earn the host nothing; only
`FREE_QUALIFICATION` counts toward qualification. The preflight response also carries `free`.

It is **advisory**: the future call-request API must call it and then `presence.reserve` in the same
flow, and treat a failed reservation as `HOST_BUSY`. Eligibility does not create sessions or touch
coins. Exposed read-only as `GET /api/hosts/:hostId/call-eligibility?callType=`.

## 9. Free-call qualification (Step 12)

Requirement: **3,600 seconds** (`QUALIFICATION_REQUIRED_SECONDS`) of verified, connected free
conversation, cumulative across calls ([ADR 0004](adr/0004-qualification-from-trusted-events.md)).

### Trusted input

The mobile app never reports durations. The calling module (LiveKit webhooks after signature
verification, server side) records **participant connection events**:

```ts
recordConnectionEvent({ eventId, callId, userId, role: 'HOST' | 'CUSTOMER',
                        type: 'JOINED' | 'LEFT', occurredAt })
```

Stored as `CallEvent` (`PARTICIPANT_JOINED`/`PARTICIPANT_LEFT`) with `eventKey = eventId` (unique):
a duplicate or replayed event is ignored. The event must name the call's customer or the host's
user in the matching role. Events may arrive in any order.

### Settlement

When the call ends, the calling module calls `settleQualificationCall(callId)`. In one transaction:

1. Lock the host's `HostQualification` row (created on first use).
2. If an entry for the call exists, return it (each call contributes at most once; also enforced by
   the unique `HostQualificationEntry.callId`).
3. Exclusions, recorded as **0 seconds with a flag** so the decision is auditable and final:
   `TEST_CALL` (`CallSession.isTest`), `NOT_FREE_QUALIFICATION`, `CALL_NOT_COMPLETED` (failed,
   missed, rejected, cancelled), `SELF_CALL`, `INVALID_EVENT_SEQUENCE`.
4. Build each participant's intervals from the events sorted by time: JOINED opens, LEFT closes;
   JOINED while open, or LEFT while closed, is an invalid sequence. An interval still open at the
   end is closed at `CallSession.endedAt`. Intervals are clipped to `[connectedAt, endedAt]`.
5. **Eligible seconds = total overlap** of host and customer intervals (time both were connected),
   floored to whole seconds; never the sum of the two.
6. Fraud signals (flags only, they do not change the count): `REPEATED_CUSTOMER` (3 or more earlier
   settled calls from this customer to this host in 24 h), `NEW_CUSTOMER_ACCOUNT` (customer account
   under 24 h old at connection).
7. Insert the entry; add the seconds to `completedSeconds`; on crossing 3,600 set
   `QUALIFICATION_COMPLETED` and `completedAt`.

Calls that are still active are refused (`CALL_NOT_ENDED`) and can be settled later.

## 10. Monetization (Step 13)

```
(no row) ──host request──> PENDING_REVIEW ──admin activate──> ACTIVE ──admin suspend──> SUSPENDED
                               │                                                      │
                               └──admin reject──> REJECTED ──host request──> PENDING_REVIEW
                                                                   SUSPENDED ──admin activate──> ACTIVE
```

**Conditions** (checked when the host requests, and re-checked inside the activation transaction
with rows locked): application APPROVED and `isApproved`; KYC APPROVED; owner in good standing; not
removed from discovery; qualification `QUALIFICATION_COMPLETED` with `completedSeconds ≥ 3600`.

- Activation records the admin, the time and the reason in `HostMonetization` and an
  `AdminAuditLog` entry (`MONETIZATION_ACTIVATED`/`_REJECTED`/`_SUSPENDED`) in the same transaction,
  requires `expectedVersion`, refuses self-review and re-checks the admin role under lock.
- It never creates or modifies wallets, coin ledgers, earnings or payouts. Earnings start only from
  paid calls created after activation.
- `isMonetizationEligible` (`host-access.ts`) reads `HostMonetization.status = ACTIVE`; future
  billing and settlement must call `requireMonetizationEligibleHost` / check it per call.
- Payout destinations (`PayoutDestination`) exist in the schema but nothing creates them, so
  activation does not require one. The payout module must require a verified destination before
  any withdrawal.

## 11. Admin authorization and audit

Every `/api/admin/*` handler calls `requireAdmin` first (session → database `role = ADMIN` → good
standing). Decisions re-check the role under a row lock and forbid acting on the admin's own host
profile. **MFA is not enforced**: Clerk MFA needs a paid plan and was removed at the owner's request
(see `admin-access.md` for compensating controls). Audit entries are append-only rows in
`AdminAuditLog`: actor, action, entity, old/new values, never secrets.

## 12. Database entities

New in Steps 9–13 (one additive migration, `20261123T0341_steps_9_13_…`):

| Entity | Purpose | Key constraints |
|---|---|---|
| `HostAvailability` | Host call settings | `hostId` unique |
| `HostPresence` | Postgres presence adapter: heartbeat, reservation | `hostId` unique, `reservationId` unique |
| `PricingVersion` | Global pricing history | `version` unique; index `effectiveFrom` |
| `HostMonetization` | Monetization decision | `hostId` unique; index `(status, requestedAt)` |
| `HostProfile` + `discoveryHidden{At,By,Reason}` | Admin removal from discovery | partial index `host_discovery`, GIN `host_languages` |
| `HostQualificationEntry` + `customerId`, `flags` | Who called; exclusion and fraud flags | index `(qualificationId, customerId, verifiedAt)` |
| `CallSession` + `isTest`, `pricingVersionId` | Test-call exclusion; pricing traceability | FK to `PricingVersion` |

Reused unchanged: `User`, `HostProfile`, `HostKycApplication`, `HostQualification`,
`HostQualificationEntry` (callId unique), `CallSession` (rate snapshot columns), `CallEvent` (unique
`eventKey`), `Category`, `HostCategory`, `UserBlock`, `AdminAuditLog`.

Present but unused (kept: no destructive migrations): `HostProfile.isOnline`/`lastHeartbeatAt`,
`HostQualification.approvedAt`/`approvedBy`, `MonetizationStatus` values `PENDING_APPROVAL`/`ACTIVE`/
`SUSPENDED`, `HostPricing`, `PlatformSetting`.

Future modules already modelled: `CallParticipant`, `CallConnectionInterval`, `CallCharge`,
`CoinWallet`, `CoinLot`, `CoinLedgerEntry`, `CoinPackage`, `PaymentOrder`, `PaymentWebhookEvent`,
`FinancialAccount`, `JournalTransaction`, `LedgerEntry`, `HostEarning`, `PayoutDestination`,
`PayoutRequest`, `PayoutWebhookEvent`, `Refund`, `CallRating`, `UserReport`, `UserDevice`, `Notification`.

## 13. API contracts

All require a Clerk session (`401 UNAUTHENTICATED`). Identity always comes from the session.

| Method and path | Caller | Notes |
|---|---|---|
| `GET /api/hosts` | Signed-in user | Discovery search |
| `GET /api/hosts/:hostId` | Signed-in user | Public profile; 404 unless discoverable |
| `GET /api/hosts/:hostId/availability` | Signed-in user | `{ state, available, audio, video }` |
| `GET /api/hosts/:hostId/call-eligibility?callType=` | Signed-in user | Advisory eligibility for the caller |
| `GET /api/pricing` | Signed-in user | Current rates (coins), billing interval |
| `GET` / `PATCH /api/hosts/me/availability` | Approved host | Call settings |
| `GET` / `PATCH /api/hosts/me/call-preferences` | Host applicant / monetized host | "Accept paid calls" (Step 15.1, §18) |
| `POST /api/hosts/me/heartbeat` | Approved host | Presence heartbeat |
| `GET /api/hosts/qualification/me` | Host applicant | Progress, monetization status, `canRequestMonetization` |
| `POST /api/hosts/monetization/request` | Approved host | Request review (idempotent while pending) |
| `GET` / `POST /api/admin/pricing` | Admin | History and current; create a version |
| `POST /api/admin/hosts/:hostId/discovery/hide`, `/restore` | Admin | Remove from or return to discovery |
| `GET /api/admin/monetization` | Admin | Queue (default `PENDING_REVIEW`) |
| `GET /api/admin/monetization/:hostId` | Admin | Qualification, entries, flags, KYC and application summary, checks |
| `POST /api/admin/monetization/:hostId/activate`, `/reject`, `/suspend` | Admin | Decisions with `expectedVersion` |

Server-side contracts with no HTTP route: `presence.reserve/extend/release`,
`recordConnectionEvent`, `settleQualificationCall`, `snapshotPricing`, `splitIntervalCharge`,
`evaluateCallEligibility`.

## 14. Invariants

1. A host is public only when the visibility rule holds; content shown is published content.
2. Availability `available` implies discoverable, online, accepting calls and not reserved.
3. At most one live reservation per host; a reservation id holds at most one host.
4. A call contributes to qualification at most once; `completedSeconds` equals the sum of its
   entries' `eligibleSeconds`.
5. Eligible seconds never exceed the call's connected duration or either participant's connected time.
6. Monetization is `ACTIVE` only if, at activation, every condition in §10 held with `completedSeconds ≥ 3600`.
7. Pricing versions are immutable; a call's prices never change after creation.
8. Coins are integers; money is integer paise; commissions are integer basis points; no floats.
9. Every admin decision has exactly one `AdminAuditLog` entry, written in the same transaction.

## 15. Failure handling and concurrency

| Concern | Strategy |
|---|---|
| Concurrent admin decisions | Row lock (`FOR NO KEY UPDATE`) + `expectedVersion`; the loser gets 409 |
| Admin role revoked mid-request | Role re-checked under lock inside the transaction |
| Two calls for one host | Single conditional `UPDATE` reservation; unique `reservationId` |
| Duplicate / replayed connection events | Unique `CallEvent.eventKey`; duplicates are ignored |
| Concurrent settlements | Qualification row lock serializes a host's settlements; unique `callId` rejects a second entry for the same call |
| Concurrent pricing updates | `expectedLatestVersion` + unique `version` → 409 |
| Crashed client or call system | Heartbeats and reservations expire |
| Storage outage while signing photos | Photo URL degrades to `null`; the rest of the response is served |
| Transaction failure | Everything in a decision or settlement is in one transaction; nothing is partially written |

## 16. Customer coin wallet, payments and accounting (Step 14)

Coins are what customers spend; host earnings (later) are INR paise. The two never mix: coins live in
the coin ledger, money in the paise journal. **Real payments are disabled**: only a sandbox provider
exists, and enabling a live one is gated on the compliance items in
[ADR 0009](adr/0009-payments-compliance.md).

### Wallet ([ADR 0007](adr/0007-coin-wallet.md))

- `CoinWallet` balances: paid (`purchasedCoins`), bonus, and held. Available = paid + bonus − held.
- Coins sit in **lots** (one per purchase and bucket). Debits take the oldest lot first, paid before
  bonus within a purchase.
- Primitives (server-side, inside a finance transaction): `creditCoins`, `debitCoins`, `reserveCoins`,
  `captureHold`, `releaseHold`, `reverseLots`, `restoreLots`. Each locks the wallet row, is idempotent by
  operation key, appends one `CoinLedgerEntry` per lot touched with the running balance, and refuses to
  go negative. CHECK constraints enforce the same in the database.
- Ledger tables (`CoinLedgerEntry`, `JournalTransaction`, `LedgerEntry`) are **append-only**: database
  triggers refuse UPDATE/DELETE/TRUNCATE. Corrections are compensating entries.

### Packages and orders

- `CoinPackage`: admin-managed price (paise), coins, bonus coins, INR only, status, display order, sale
  window, version. Nothing is hardcoded.
- `POST /api/payments/orders` snapshots the package (price, coins, currency, name, version) into a
  `PaymentOrder`, creates the provider order server-side and returns only public checkout data. The
  client's idempotency key makes retries return the same order. 20 orders per customer per hour.
- Coins are credited **only** from a verified provider event or reconciliation via the provider API,
  with amount and currency matched to the order, exactly once (`payment:<orderId>` for both the coin
  credit and the journal).

### Webhooks ([ADR 0008](adr/0008-payment-provider-and-webhooks.md))

`POST /api/webhooks/payments/:provider`: signature over the raw body, constant-time comparison,
5-minute replay window, 64 KB limit; one processing per `(provider, event id)`; normalized payloads
only; unknown order → 503 so the provider retries; mismatches recorded, never credited.

### Accounting (paise, double entry)

| Event | Debit | Credit |
|---|---|---|
| Purchase captured | `ASSET:PAYMENT_CLEARING:<PROVIDER>` | `LIABILITY:CUSTOMER_COINS` |
| Refund succeeded | `LIABILITY:CUSTOMER_COINS` | `ASSET:PAYMENT_CLEARING:<PROVIDER>` |

Every journal balances (checked in code, and by a deferred database trigger at commit). Amounts are
gross; GST is not split yet (pending the tax decision). Bonus and goodwill coins carry no cash and are
not journaled. Call billing will later recognise revenue from the coin liability.

### Refunds ([ADR 0010](adr/0010-refunds.md))

Admin-initiated, only for the purchase's unspent paid coins. The coins are reversed when the refund is
requested; the refund is SUCCEEDED (and journaled) only on provider confirmation; a provider failure
returns the coins; an unknown outcome stays REQUESTED and is resubmitted by reconciliation.

### Reconciliation

`runReconciliation` (admin endpoint, schedulable): fetches open orders and refunds from the provider
and applies them through the webhook path, resubmits unaccepted refunds, cancels expired orders,
releases expired holds, and reports wallets whose balances disagree with their ledger, lots or holds.

### APIs

| Method and path | Caller |
|---|---|
| `GET /api/wallet/me` | Signed-in user: available, held, paid and bonus coins |
| `GET /api/wallet/transactions` | Signed-in user: own ledger (no internal fields) |
| `GET /api/wallet/packages` | Signed-in user: packages on sale |
| `POST /api/payments/orders`, `GET /api/payments/orders/:orderId` | Signed-in user (own orders only) |
| `POST /api/payments/orders/:orderId/test-checkout` | Signed-in user, own sandbox order; development only (404 otherwise, always in production; §18) |
| `POST /api/webhooks/payments/:provider` | Provider (signature) |
| `GET`/`POST /api/admin/coin-packages`, `PATCH …/:packageId` | Admin (audited, versioned) |
| `GET /api/admin/wallets/:userId`, `…/transactions`, `POST …/adjustments` | Admin (adjustments need a reason; audited; not own wallet) |
| `GET /api/admin/payments/orders`, `…/:orderId`, `POST …/:orderId/refunds` | Admin |
| `GET /api/admin/payments/refunds`, `GET /api/admin/payments/webhook-events` | Admin |
| `POST /api/admin/payments/reconcile` | Admin (audited) |
| `POST /api/admin/payments/sandbox/events` | Admin, sandbox provider only, never in production |

Configuration: `PAYMENT_PROVIDER=sandbox`, `SANDBOX_PAYMENT_WEBHOOK_SECRET` (32+ chars); the sandbox
is refused in production unless `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION=true`. Unset: purchases and
refunds answer 503 `PAYMENTS_DISABLED`; wallet reads still work.

### Invariants

1. A wallet's paid and bonus balances equal the sums of its ledger entries and of its lots' remaining
   coins; its held balance equals its live holds. Balances are never negative.
2. A payment order credits coins at most once, only after verified confirmation of its exact amount
   and currency.
3. Every journal balances; ledger rows are never updated or deleted.
4. A refund never exceeds the order's paid amount or the value of its unspent paid coins.

## 17. Calls: LiveKit, Socket.IO, billing and settlement (Step 15)

See [ADR 0011](adr/0011-call-billing.md) (billing), [ADR 0012](adr/0012-realtime-and-recovery.md)
(infrastructure) and [deployment-calls.md](deployment-calls.md).

### Lifecycle (`CallSession.status`)

```
REQUESTED --host accepts--> ACCEPTED --first participant joins--> CONNECTING --both connected--> ACTIVE --end--> COMPLETED
REQUESTED --host rejects--> REJECTED | --customer cancels--> CANCELLED | --45 s, no answer--> MISSED
ACCEPTED/CONNECTING --customer cancels--> CANCELLED | --90 s, never connected / room error--> FAILED
ACTIVE --apart > 60 s / low balance / 4 h / room closed / a participant ends--> COMPLETED
```

`COMPLETED` is the "ended" state (the existing enum value). Every transition runs in a transaction with
the call row locked and appends a `CallEvent` (audit trail). Two partial unique indexes refuse a second
open call for one host or one customer.

### Request flow

1. `POST /api/calls` → `requireCustomer`, visibility (`findVisibleHost`), **`evaluateCallEligibility`**
   (now also `HOST_AWAITING_MONETIZATION` after qualification without monetization).
2. Inside the call-creating transaction: read the host's "Accept paid calls" setting and monetization
   status under a share lock (`readBillingPreference`), decide the billing mode, snapshot pricing
   (`snapshotPricing`) into the call and record both on the `REQUESTED` event; paid calls hold
   interval 1 (`reserveCoins`). An optional `expectedBillingMode` (what the app showed) makes a
   mismatch fail with `409 BILLING_MODE_CHANGED` instead of creating the call (Step 15.1, §18).
3. Insert the call (database refuses double booking), reserve the host (`presence.reserve`, Redis).
4. Notify the host (`call:incoming`); schedule the expiry check.
5. Host `POST /api/calls/:id/accept` → LiveKit room; each participant `POST /api/calls/:id/token`.
6. LiveKit webhooks feed `recordConnectionEvent` (the qualification module); `advanceCall` moves the
   call to CONNECTING/ACTIVE and bills.

### Billing and settlement

Per started interval of verified overlap: capture that interval's hold, write a `CallCharge` and one
balanced journal (customer coin liability at purchase cost → host earnings payable + platform revenue,
or bonus-coin subsidy). One interval is always held ahead; when it cannot be, the customer is warned and
the call ends at the last covered interval. Settlement, exactly once per call, charges what remains,
releases unused holds and writes one `HostEarning`. Free qualification calls go through
`settleQualificationCall`; Free Mode calls (`FREE_HOST_MODE`) record only their connected time.
Participant events that arrive after a call is settled are ignored.

### APIs and events

| Method and path | Caller |
|---|---|
| `POST /api/calls` | Customer: request a call (`hostId`, `callType`, `idempotencyKey`, optional `expectedBillingMode`) |
| `GET /api/calls/current`, `GET /api/calls/history?role=customer\|host`, `GET /api/calls/:id` | Participant |
| `POST /api/calls/:id/accept`, `/reject` | Host |
| `POST /api/calls/:id/cancel` | Customer (before connection) |
| `POST /api/calls/:id/end` | Either participant |
| `POST /api/calls/:id/token` | Either participant (LiveKit URL + 10-minute token) |
| `POST /api/webhooks/livekit` | LiveKit (signature) |
| `POST /api/internal/calls/sweep` | Scheduler (bearer secret) |

Socket.IO events (server → user only): `call:incoming`, `call:accepted`, `call:rejected`,
`call:cancelled`, `call:connecting`, `call:started`, `call:ended`, `call:failed`,
`call:participant-status`, `call:billing-update`, plus `call:sync` on every connection.

## 18. Host Free Mode, call classification and test payments (Step 15.1)

See [ADR 0013](adr/0013-host-free-mode-and-billing-snapshot.md) and
[ADR 0014](adr/0014-dummy-payments.md). Mobile contract and device checklist:
[mobile-calls-and-wallet.md](mobile-calls-and-wallet.md).

### Three call classifications (`CallSession.billingMode`)

| Mode | When (decided at call creation) | Customer pays | Host earns | Counts toward qualification |
|---|---|---|---|---|
| `FREE_QUALIFICATION` | Monetization not `ACTIVE` (host still qualifying) | 0 | 0 | Yes (verified overlap) |
| `FREE_HOST_MODE` | Monetization `ACTIVE`, "Accept paid calls" **off** | 0 | 0 | No |
| `PAID` | Monetization `ACTIVE`, "Accept paid calls" **on** | Pricing snapshot per started minute | Host share (paise) | No |

`SUSPENDED` monetization blocks calls (`MONETIZATION_SUSPENDED`); qualified-but-not-active hosts get
`HOST_AWAITING_MONETIZATION`. The 3,600-second qualification rule and the pricing model are unchanged.

### "Accept paid calls" (`HostAvailability.acceptPaidCalls`, default `true`)

- `GET /api/hosts/me/call-preferences` → `{ acceptPaidCalls, monetizationStatus, canChange, newCallBillingMode }`
  (any host applicant).
- `PATCH /api/hosts/me/call-preferences` `{ acceptPaidCalls }` → approved host in good standing with
  monetization `ACTIVE` only (`403 MONETIZATION_NOT_ACTIVE` / `HOST_NOT_ELIGIBLE` otherwise). The body
  is strict; there is no host id, so a customer or another host can never change it. Because nobody can
  change it before activation, a newly monetized host starts with paid calls on.
- The setting applies to **new** calls only. The settings row is updated under `FOR NO KEY UPDATE`;
  call creation reads it `FOR SHARE` in its own transaction, so a change and a call request serialize:
  the call is created with the value committed at that moment, and the mode (with
  `hostAcceptPaidCalls` and `monetizationStatus`) is recorded on its `REQUESTED` event. Nothing
  changes an existing call's billing mode or historical classification.
- Discovery shows `pricing.billingMode: 'FREE_HOST_MODE'` with zero rates; Free Mode hosts stay
  discoverable and callable. Call views carry `billingMode` and `free`.

### Test payments (development only)

`POST /api/payments/orders/:orderId/test-checkout` `{ outcome: SUCCESS | FAILED | CANCELLED | DELAYED | DUPLICATE_WEBHOOK }`
for the caller's own `PENDING` sandbox order. It needs `ENABLE_DUMMY_PAYMENTS=true`, a non-production
`NODE_ENV` and `PAYMENT_PROVIDER=sandbox`; otherwise `404 DUMMY_PAYMENTS_DISABLED`. SUCCESS and
DUPLICATE_WEBHOOK sign a provider event built from the order's own amount and currency, verify it like
the webhook route and process it through `processProviderEvent` (credit once per order, event id
idempotency). Orders and wallet history mark sandbox purchases (`sandbox: true`); their journals use
`ASSET:PAYMENT_CLEARING:SANDBOX`, never a real provider's clearing account. In production the admin
sandbox simulator is refused as well, even with `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION=true`.

### Verification (2026-11-24)

- In-memory service and HTTP-handler tests: `host-free-mode.test.ts` (classifications, preference API
  authorization, mid-call switching both ways, snapshot race, `BILLING_MODE_CHANGED`, durations
  20/60/61/125/180/181 s → 1/1/2/3/3/4 minutes), `dummy-payments.test.ts` (gate, outcomes,
  duplicate credit, marking, client input).
- PostgreSQL (Supabase dev database, committed transactions, production stores):
  `calls-postgres.live.test.ts`; see the Step 15.1 report for results. LiveKit, Clerk and the clock
  are simulated there; physical devices are not covered (see the mobile checklist).

## 19. Caller identity and host earnings (Step 16)

### Caller identity
Every call view (REST, `call:incoming`, `call:accepted`, `call:sync`) carries `counterpart`, the other
participant as this viewer may see them:
- customer view → `{ role: 'HOST', hostId, name }`: the host's public (discovery) name;
- host view → `{ role: 'CUSTOMER', name }`: the customer's **first name only** (first word of
  `User.name`, at most 40 characters). Never surname, email, phone, photo or user id.
- `name` is `null` for a deleted account. LiveKit tokens carry the same names (`participant.name`),
  never the full account name. Push notifications stay generic ("Incoming audio call").

### Earnings (`src/server/earnings`, read-only)
`HostEarning` (one per paid call, written at settlement) is reported; the ledger is what it is checked
against. Nothing here changes an earning's status: payouts are not built, so earnings stay `PENDING`.
Refunds never touch earnings (ADR 0010: only unspent coins are refundable).

| Method and path | Caller | Notes |
|---|---|---|
| `GET /api/hosts/me/earnings` | Host applicant | Net paise only: lifetime, today (from IST midnight), last 7 / 30 days, by status; `payoutsAvailable: false` |
| `GET /api/admin/earnings?from&to` | Admin | Gross / commission / net by status for the period; all-time ledger accounts and reconciliation |
| `GET /api/admin/earnings/hosts?from&to&page&pageSize` | Admin | Earned totals per host, largest net first |
| `GET /api/admin/earnings/hosts/:hostId?page&pageSize` | Admin | One host's totals by status and earnings, newest first |
| `GET /api/admin/earnings/reconcile?limit` | Admin | Per-call issues and ledger position; `ok` when both are clean |

Reconciliation per call: earning gross/net = sum of `CallCharge`; commission = gross − net; call
totals = earning; host share posted to `LIABILITY:HOST_EARNINGS_PAYABLE` = charges; no earning on a
free call; no settled paid call without one. Globally: payable balance = outstanding earnings
(PENDING/AVAILABLE/PROCESSING) + host share charged on calls not settled yet (`differencePaise` = 0).
Reports only; nothing is corrected automatically. Verified on the dev database 2026-12-04
(`earnings-postgres.live.test.ts`).

## 20. Future integration

| System | Integration point |
|---|---|
| LiveKit | Webhook route verifies the signature, maps `participant_joined/left` to `recordConnectionEvent`, `room_finished` to call completion then `settleQualificationCall` (free) or billing (paid) |
| Socket.IO | Host app connection calls the heartbeat (or the Redis adapter directly); call requests are pushed to hosts; server never trusts client call state |
| Redis | `RedisPresenceService` implementing `PresenceService` (TTL keys, `SET NX PX` reservations, online-host set for the `available` filter) |
| BullMQ | Jobs: settle ended calls, sweep presence, retry LiveKit events, billing ticks |
| Call request API | `evaluateCallEligibility` → `presence.reserve` → create `CallSession` with `snapshotPricing` → LiveKit room |
| Coin wallet (built, Step 14) | Call billing: `reserveCoins` at call start (balance check for `requiresBalanceCheck`), `captureHold` per the coins used with `splitIntervalCharge`, plus revenue-recognition journals |
| Payments (built, sandbox only) | Live provider per ADR 0008/0009; INR checkout with taxes shown |
| Earnings / payouts | `HostEarning` in paise from paid calls only, gated on `isMonetizationEligible`; payouts require a verified `PayoutDestination` |
