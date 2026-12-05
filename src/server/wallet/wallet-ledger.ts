import { ApiError } from '@/lib/api/response';
import type { FinanceTx } from '@/server/finance/finance-store';
import { ZERO, type CoinBucket, type CoinTransactionType, type HoldRow, type LedgerEntryRow, type LotRow, type WalletRow } from '@/server/finance/finance-types';

/**
 * Coin wallet primitives. They run inside a caller's `FinanceTx`, so a purchase credit commits
 * with its order status and journal, and a refund reversal with its refund row.
 *
 * Every operation:
 *  - locks the wallet row first (concurrent operations on one wallet are serialized);
 *  - is idempotent by `operationKey` (or `holdKey`): a repeat returns the first result unchanged;
 *  - appends immutable ledger entries, one per lot touched, each with the balance after it;
 *  - never lets a balance go negative (checked here, and by CHECK constraints in the database).
 *
 * Coins are held in lots (one per purchase and bucket). Debits take the oldest lot first, paid
 * coins before bonus coins of the same purchase (docs/adr/0007-coin-wallet.md).
 */

export type LedgerReference = { referenceType: string | null; referenceId: string | null; actorUserId?: string | null; reason?: string | null };

export type WalletOperationResult = {
  duplicate: boolean;
  entries: LedgerEntryRow[];
  balance: { purchasedCoins: bigint; bonusCoins: bigint; heldCoins: bigint };
};

export function availableCoins(wallet: Pick<WalletRow, 'purchasedCoins' | 'bonusCoins' | 'heldCoins'>): bigint {
  return wallet.purchasedCoins + wallet.bonusCoins - wallet.heldCoins;
}

export function insufficientCoins(available: bigint, requested: bigint): ApiError {
  return new ApiError(409, 'INSUFFICIENT_COINS', 'Not enough coins.', { availableCoins: Number(available), requestedCoins: Number(requested) });
}

function operationConflict(message: string): ApiError {
  return new ApiError(409, 'WALLET_OPERATION_CONFLICT', message);
}

function assertPositive(coins: bigint, what = 'coins'): void {
  if (coins <= ZERO) throw new Error(`${what} must be positive`);
}

/** Oldest lot first; within one purchase, paid coins before bonus coins. */
export function spendingOrder(lots: readonly LotRow[]): LotRow[] {
  const bucketRank = (b: CoinBucket) => (b === 'PURCHASED' ? 0 : 1);
  return [...lots].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || bucketRank(a.bucket) - bucketRank(b.bucket) || a.id.localeCompare(b.id),
  );
}

type Movement =
  | { kind: 'new-lot'; bucket: CoinBucket; coins: bigint; type: CoinTransactionType; sourceType: string; sourceId: string | null; paymentOrderId: string | null }
  | { kind: 'lot'; lot: LotRow; delta: bigint; type: CoinTransactionType };

/** Applies lot movements and writes one ledger entry per movement. Caller has locked the wallet. */
async function apply(
  tx: FinanceTx,
  wallet: WalletRow,
  operationKey: string,
  movements: Movement[],
  reference: LedgerReference,
  heldCoins: bigint = wallet.heldCoins,
): Promise<WalletOperationResult> {
  let purchased = wallet.purchasedCoins;
  let bonus = wallet.bonusCoins;
  const entries = [];
  for (const [i, m] of movements.entries()) {
    let lotId: string;
    let bucket: CoinBucket;
    let delta: bigint;
    if (m.kind === 'new-lot') {
      assertPositive(m.coins);
      const lot = await tx.insertLot({
        walletId: wallet.id,
        bucket: m.bucket,
        originalCoins: m.coins,
        remainingCoins: m.coins,
        sourceType: m.sourceType,
        sourceId: m.sourceId,
        sourcePaymentOrderId: m.paymentOrderId,
      });
      lotId = lot.id;
      bucket = m.bucket;
      delta = m.coins;
    } else {
      if (m.delta === ZERO) continue;
      const remaining = m.lot.remainingCoins + m.delta;
      if (remaining < ZERO || remaining > m.lot.originalCoins) throw new Error(`Lot ${m.lot.id} would leave its bounds`);
      await tx.setLotRemaining(m.lot.id, remaining);
      lotId = m.lot.id;
      bucket = m.lot.bucket;
      delta = m.delta;
    }
    if (bucket === 'PURCHASED') purchased += delta;
    else bonus += delta;
    entries.push({
      walletId: wallet.id,
      lotId,
      bucket,
      type: m.type,
      deltaCoins: delta,
      balanceAfterCoins: purchased + bonus,
      operationKey,
      idempotencyKey: `${operationKey}#${i}`,
      referenceType: reference.referenceType,
      referenceId: reference.referenceId,
      actorUserId: reference.actorUserId ?? null,
      reason: reference.reason ?? null,
    });
  }
  if (purchased < ZERO || bonus < ZERO || heldCoins < ZERO || heldCoins > purchased + bonus) throw new Error('Wallet balance would become invalid');
  const written = await tx.appendLedger(entries);
  await tx.updateWallet(wallet.id, { purchasedCoins: purchased, bonusCoins: bonus, heldCoins });
  return { duplicate: false, entries: written, balance: { purchasedCoins: purchased, bonusCoins: bonus, heldCoins } };
}

/** The earlier result of an operation key, or null. Checked after the wallet lock, so concurrent repeats see it. */
async function replay(tx: FinanceTx, wallet: WalletRow, operationKey: string): Promise<WalletOperationResult | null> {
  const entries = await tx.findOperation(operationKey);
  if (entries.length === 0) return null;
  if (entries.some((e) => e.walletId !== wallet.id)) throw operationConflict('This operation key belongs to another wallet.');
  return { duplicate: true, entries, balance: { purchasedCoins: wallet.purchasedCoins, bonusCoins: wallet.bonusCoins, heldCoins: wallet.heldCoins } };
}

/** Lot debits taking `coins` in spending order. */
function takeFromLots(lots: readonly LotRow[], coins: bigint, type: CoinTransactionType): Movement[] {
  const movements: Movement[] = [];
  let left = coins;
  for (const lot of spendingOrder(lots)) {
    if (left === ZERO) break;
    const take = lot.remainingCoins < left ? lot.remainingCoins : left;
    if (take > ZERO) movements.push({ kind: 'lot', lot, delta: -take, type });
    left -= take;
  }
  if (left > ZERO) throw new Error('Wallet lots do not cover its balance');
  return movements;
}

// ---------------------------------------------------------------------------
// Credits and debits
// ---------------------------------------------------------------------------

export type CreditLine = { bucket: CoinBucket; coins: bigint; type: CoinTransactionType };

/** Adds coins as new lots (one per line). Used for purchases (paid + bonus) and admin goodwill credits (bonus). */
export async function creditCoins(
  tx: FinanceTx,
  input: { userId: string; operationKey: string; lines: CreditLine[]; source: { type: string; id: string | null; paymentOrderId?: string | null } } & LedgerReference,
): Promise<WalletOperationResult> {
  const wallet = await tx.lockWallet(input.userId);
  const previous = await replay(tx, wallet, input.operationKey);
  if (previous !== null) return previous;
  const lines = input.lines.filter((l) => l.coins > ZERO);
  if (lines.length === 0) throw new Error('A credit needs coins');
  return apply(
    tx,
    wallet,
    input.operationKey,
    lines.map((l) => ({
      kind: 'new-lot',
      bucket: l.bucket,
      coins: l.coins,
      type: l.type,
      sourceType: input.source.type,
      sourceId: input.source.id,
      paymentOrderId: input.source.paymentOrderId ?? null,
    })),
    input,
  );
}

/** Takes coins that are not held, oldest lot first. Refuses (409 INSUFFICIENT_COINS) rather than going negative. */
export async function debitCoins(
  tx: FinanceTx,
  input: { userId: string; operationKey: string; coins: bigint; type: CoinTransactionType } & LedgerReference,
): Promise<WalletOperationResult> {
  assertPositive(input.coins);
  const wallet = await tx.lockWallet(input.userId);
  const previous = await replay(tx, wallet, input.operationKey);
  if (previous !== null) return previous;
  const available = availableCoins(wallet);
  if (input.coins > available) throw insufficientCoins(available, input.coins);
  return apply(tx, wallet, input.operationKey, takeFromLots(await tx.listSpendableLots(wallet.id), input.coins, input.type), input);
}

// ---------------------------------------------------------------------------
// Holds: reserve, capture, release
// ---------------------------------------------------------------------------

export type HoldResult = { duplicate: boolean; hold: Pick<HoldRow, 'holdKey' | 'amountCoins' | 'capturedCoins' | 'status' | 'expiresAt'> };

/** Reserves available coins under `holdKey` until `expiresAt`. Repeating the same reservation is idempotent. */
export async function reserveCoins(
  tx: FinanceTx,
  input: { userId: string; holdKey: string; coins: bigint; expiresAt: Date; referenceType?: string | null; referenceId?: string | null },
): Promise<HoldResult> {
  assertPositive(input.coins);
  const wallet = await tx.lockWallet(input.userId);
  const existing = await tx.lockHold(input.holdKey);
  if (existing !== null) {
    if (existing.walletId !== wallet.id || existing.amountCoins !== input.coins) throw operationConflict('This hold key is already used for a different reservation.');
    return { duplicate: true, hold: existing };
  }
  const available = availableCoins(wallet);
  if (input.coins > available) throw insufficientCoins(available, input.coins);
  const hold = await tx.insertHold({
    walletId: wallet.id,
    holdKey: input.holdKey,
    amountCoins: input.coins,
    referenceType: input.referenceType ?? null,
    referenceId: input.referenceId ?? null,
    expiresAt: input.expiresAt,
  });
  await tx.updateWallet(wallet.id, { purchasedCoins: wallet.purchasedCoins, bonusCoins: wallet.bonusCoins, heldCoins: wallet.heldCoins + input.coins });
  return { duplicate: false, hold };
}

/**
 * Captures `coins` (at most the held amount; 0 captures nothing) from a hold: the whole hold is
 * lifted and the captured coins are debited. Repeating the same capture is idempotent.
 */
export async function captureHold(
  tx: FinanceTx,
  input: { userId: string; holdKey: string; coins: bigint; type: CoinTransactionType } & LedgerReference,
): Promise<HoldResult & { debit: WalletOperationResult | null }> {
  if (input.coins < ZERO) throw new Error('coins cannot be negative');
  const wallet = await tx.lockWallet(input.userId);
  const hold = await tx.lockHold(input.holdKey);
  if (hold === null || hold.walletId !== wallet.id) throw new ApiError(404, 'HOLD_NOT_FOUND', 'Coin hold not found.');
  if (hold.status === 'CAPTURED') {
    if (hold.capturedCoins !== input.coins) throw operationConflict('This hold was captured for a different amount.');
    return { duplicate: true, hold, debit: null };
  }
  if (hold.status === 'RELEASED') throw operationConflict('This hold was released.');
  if (input.coins > hold.amountCoins) throw operationConflict('Cannot capture more than was held.');

  const heldAfter = wallet.heldCoins - hold.amountCoins;
  let debit: WalletOperationResult | null = null;
  if (input.coins > ZERO) {
    const movements = takeFromLots(await tx.listSpendableLots(wallet.id), input.coins, input.type);
    debit = await apply(tx, wallet, `capture:${input.holdKey}`, movements, input, heldAfter);
  } else {
    await tx.updateWallet(wallet.id, { purchasedCoins: wallet.purchasedCoins, bonusCoins: wallet.bonusCoins, heldCoins: heldAfter });
  }
  await tx.updateHold(hold.id, { status: 'CAPTURED', capturedCoins: input.coins });
  return { duplicate: false, hold: { ...hold, status: 'CAPTURED', capturedCoins: input.coins }, debit };
}

/** Releases a held reservation. Idempotent; a captured hold cannot be released. */
export async function releaseHold(tx: FinanceTx, input: { userId: string; holdKey: string }): Promise<HoldResult> {
  const wallet = await tx.lockWallet(input.userId);
  const hold = await tx.lockHold(input.holdKey);
  if (hold === null || hold.walletId !== wallet.id) throw new ApiError(404, 'HOLD_NOT_FOUND', 'Coin hold not found.');
  if (hold.status === 'RELEASED') return { duplicate: true, hold };
  if (hold.status === 'CAPTURED') throw operationConflict('This hold was already captured.');
  await tx.updateWallet(wallet.id, { purchasedCoins: wallet.purchasedCoins, bonusCoins: wallet.bonusCoins, heldCoins: wallet.heldCoins - hold.amountCoins });
  await tx.updateHold(hold.id, { status: 'RELEASED', capturedCoins: ZERO });
  return { duplicate: false, hold: { ...hold, status: 'RELEASED' } };
}

// ---------------------------------------------------------------------------
// Specific lots: refund reversals and their restoration
// ---------------------------------------------------------------------------

/**
 * Takes coins from specific lots (refund reversal). Held coins are never taken: the reversal must
 * fit in the available balance as well as in each lot.
 */
export async function reverseLots(
  tx: FinanceTx,
  input: { userId: string; operationKey: string; takes: { lot: LotRow; coins: bigint }[] } & LedgerReference,
): Promise<WalletOperationResult> {
  const wallet = await tx.lockWallet(input.userId);
  const previous = await replay(tx, wallet, input.operationKey);
  if (previous !== null) return previous;
  const total = input.takes.reduce((sum, t) => sum + t.coins, ZERO);
  const available = availableCoins(wallet);
  if (total > available) throw insufficientCoins(available, total);
  return apply(
    tx,
    wallet,
    input.operationKey,
    input.takes.map((t) => ({ kind: 'lot', lot: t.lot, delta: -t.coins, type: 'REVERSAL' })),
    input,
  );
}

/** Returns coins to the lots they were reversed from (a refund that failed). */
export async function restoreLots(
  tx: FinanceTx,
  input: { userId: string; operationKey: string; gives: { lot: LotRow; coins: bigint }[] } & LedgerReference,
): Promise<WalletOperationResult> {
  const wallet = await tx.lockWallet(input.userId);
  const previous = await replay(tx, wallet, input.operationKey);
  if (previous !== null) return previous;
  return apply(
    tx,
    wallet,
    input.operationKey,
    input.gives.map((g) => ({ kind: 'lot', lot: g.lot, delta: g.coins, type: 'REVERSAL' })),
    input,
  );
}
