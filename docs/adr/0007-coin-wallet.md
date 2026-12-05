# ADR 0007: Coin wallet with lots, holds and an append-only ledger

Status: accepted (2026-11-23)

## Context
Customers buy coins with INR and spend them on calls. Balances must never go negative, concurrent
spending must not overspend, every change must be auditable and idempotent, and refunds must know
which coins came from which purchase. The initial schema already had `CoinWallet`, `CoinLot`,
`CoinLedgerEntry` and the paise journal tables (`FinancialAccount`, `JournalTransaction`,
`LedgerEntry`), unused.

## Decision
- **Reuse the existing tables**; add `CoinHold` (reservations) and audit/snapshot columns. No parallel
  wallet system.
- **Balances** live on `CoinWallet` (`purchasedCoins`, `bonusCoins`, `heldCoins`) and are only changed
  by the primitives in `src/server/wallet/wallet-ledger.ts`: `creditCoins`, `debitCoins`,
  `reserveCoins`, `captureHold`, `releaseHold`, `reverseLots`, `restoreLots`.
- **Lots**: each purchase creates a paid lot and, if any, a bonus lot. Debits take the oldest lot
  first and, within one purchase, paid coins before bonus coins. Refunds look at the purchase's own
  lots, so coins already spent are known exactly.
- **Ledger**: every movement appends one `CoinLedgerEntry` per lot touched, with the running balance,
  the operation key, the reference and (for admin adjustments) actor and reason. Entries are
  append-only: database triggers refuse UPDATE, DELETE and TRUNCATE. Corrections are compensating
  entries (e.g. `REVERSAL`).
- **Idempotency**: every operation has an operation key (`payment:<orderId>`, `refund:<refundId>`,
  `capture:<holdKey>`, `admin-adjustment:<key>`). The key is checked after the wallet row lock, so
  concurrent repeats see the first result; the unique per-entry `idempotencyKey` backs it up.
- **Concurrency**: every operation locks the wallet row (`FOR NO KEY UPDATE`) before reading the
  balance, so operations on one wallet are serialized. CHECK constraints refuse a negative balance, a
  hold larger than the balance, and a lot outside `0..original` even if code is wrong.
- **Holds** (for future call billing): reserve coins, then capture the amount actually used (the rest
  is lifted) or release. Expired holds are released by reconciliation.
- **Money journal**: only cash movements are journaled in paise (double entry): a purchase moves the
  amount from provider clearing (asset) to customer coin liability; a refund moves it back. A deferred
  trigger refuses to commit any journal whose debits and credits differ or that has fewer than two
  lines. Bonus and admin goodwill coins carry no cash and are not journaled.

## Consequences
- The wallet, ledger, lots and holds can be cross-checked (`checkIntegrity`), and reconciliation runs it.
- Call billing (later) must use `reserveCoins`/`captureHold` and post revenue recognition journals
  (liability → platform revenue and host earnings payable), using the coin value and commission
  snapshotted on the call.
- Spending order (oldest first, paid before bonus) is a product decision recorded here; changing it
  only changes `spendingOrder()`.
- Coin expiry is not implemented (`EXPIRY` exists in the enum but nothing writes it).
