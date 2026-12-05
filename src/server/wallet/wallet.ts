import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import { requireCustomer } from '@/server/discovery/discovery';
import type { FinanceStore } from '@/server/finance/finance-store';
import { toSafeNumber, ZERO, type LedgerEntryRow, type WalletRow } from '@/server/finance/finance-types';
import type { UserProfileDeps } from '@/server/users/user-profile';
import type { StoredUser } from '@/server/users/user-store';
import { availableCoins, creditCoins, debitCoins } from './wallet-ledger';
import type { adjustmentSchema } from './wallet-rules';

// Validation lives in a dependency-free module so the admin console can check input with the same rules.
export { adjustmentSchema, MAX_ADJUSTMENT_COINS } from './wallet-rules';

/**
 * Customer wallet views and admin wallet tools. Customers only read; every balance change goes
 * through a ledger operation (wallet-ledger.ts). There is no endpoint that sets a balance.
 */

export type WalletDeps = UserProfileDeps & { finance: FinanceStore; now?: () => Date };

const EMPTY: Pick<WalletRow, 'purchasedCoins' | 'bonusCoins' | 'heldCoins'> = { purchasedCoins: ZERO, bonusCoins: ZERO, heldCoins: ZERO };

function toBalance(wallet: Pick<WalletRow, 'purchasedCoins' | 'bonusCoins' | 'heldCoins'> | null) {
  const w = wallet ?? EMPTY;
  return {
    availableCoins: toSafeNumber(availableCoins(w)),
    heldCoins: toSafeNumber(w.heldCoins),
    paidCoins: toSafeNumber(w.purchasedCoins),
    bonusCoins: toSafeNumber(w.bonusCoins),
  };
}

/**
 * What a customer sees of a ledger entry: no internal ids, admin identities or notes. Purchases
 * paid through the sandbox provider are marked `sandbox` (test coins, no money received).
 */
function toCustomerTransaction(entry: LedgerEntryRow, sandboxOrders: ReadonlySet<string> = new Set()) {
  return {
    id: entry.id,
    type: entry.type,
    bucket: entry.bucket,
    coins: toSafeNumber(entry.deltaCoins),
    balanceAfter: toSafeNumber(entry.balanceAfterCoins),
    reference:
      entry.referenceType === 'PaymentOrder' ? { type: 'PAYMENT_ORDER', id: entry.referenceId, sandbox: sandboxOrders.has(entry.referenceId ?? '') } : null,
    createdAt: entry.createdAt.toISOString(),
  };
}

/** The payment orders referenced by these entries that were paid through the sandbox provider. */
async function sandboxOrdersAmong(deps: WalletDeps, rows: readonly LedgerEntryRow[]): Promise<Set<string>> {
  const ids = [...new Set(rows.filter((r) => r.referenceType === 'PaymentOrder' && r.referenceId !== null).map((r) => r.referenceId!))];
  const orders = await Promise.all(ids.map((id) => deps.finance.findOrder(id)));
  return new Set(orders.filter((o) => o !== null && o.provider === 'sandbox').map((o) => o!.id));
}

export const pageQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/** The caller's balance. A wallet that does not exist yet reads as empty (it is created on first credit). */
export async function getMyWallet(deps: WalletDeps, clerkUserId: string) {
  const customer = await requireCustomer(deps, clerkUserId);
  return { ...toBalance(await deps.finance.findWallet(customer.id)), currency: 'COINS' };
}

export async function listMyTransactions(deps: WalletDeps, clerkUserId: string, query: z.output<typeof pageQuerySchema>) {
  const customer = await requireCustomer(deps, clerkUserId);
  const wallet = await deps.finance.findWallet(customer.id);
  if (wallet === null) return { items: [], page: query.page, pageSize: query.pageSize, total: 0, totalPages: 0 };
  const { rows, total } = await deps.finance.listLedger(wallet.id, { limit: query.pageSize, offset: (query.page - 1) * query.pageSize });
  const sandboxOrders = await sandboxOrdersAmong(deps, rows);
  return { items: rows.map((row) => toCustomerTransaction(row, sandboxOrders)), page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

const USER_ID = /^[A-Za-z0-9_]{1,64}$/;

function walletNotFound(): ApiError {
  return new ApiError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
}

function toAdminEntry(entry: LedgerEntryRow, sandboxOrders: ReadonlySet<string> = new Set()) {
  return {
    ...toCustomerTransaction(entry, sandboxOrders),
    lotId: entry.lotId,
    operationKey: entry.operationKey,
    reference: entry.referenceType === null ? null : { type: entry.referenceType, id: entry.referenceId },
    actorUserId: entry.actorUserId,
    reason: entry.reason,
  };
}

export async function getWalletForAdmin(deps: WalletDeps, userId: string) {
  if (!USER_ID.test(userId)) throw walletNotFound();
  const wallet = await deps.finance.findWallet(userId);
  if (wallet === null) throw walletNotFound();
  const holds = await deps.finance.listHolds(wallet.id, ['HELD']);
  const lots = await deps.finance.listLots(wallet.id);
  return {
    userId,
    walletId: wallet.id,
    ...toBalance(wallet),
    holds: holds.map((h) => ({ holdKey: h.holdKey, coins: toSafeNumber(h.amountCoins), referenceType: h.referenceType, referenceId: h.referenceId, expiresAt: h.expiresAt.toISOString() })),
    lots: lots.map((l) => ({
      lotId: l.id,
      bucket: l.bucket,
      originalCoins: toSafeNumber(l.originalCoins),
      remainingCoins: toSafeNumber(l.remainingCoins),
      sourceType: l.sourceType,
      paymentOrderId: l.sourcePaymentOrderId,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

export async function listWalletLedgerForAdmin(deps: WalletDeps, userId: string, query: z.output<typeof pageQuerySchema>) {
  if (!USER_ID.test(userId)) throw walletNotFound();
  const wallet = await deps.finance.findWallet(userId);
  if (wallet === null) throw walletNotFound();
  const { rows, total } = await deps.finance.listLedger(wallet.id, { limit: query.pageSize, offset: (query.page - 1) * query.pageSize });
  const sandboxOrders = await sandboxOrdersAmong(deps, rows);
  return { items: rows.map((row) => toAdminEntry(row, sandboxOrders)), page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
}

/**
 * A manual adjustment with a mandatory reason, recorded as ADMIN_ADJUSTMENT ledger entries and an
 * audit entry. Credits are bonus coins (no money was paid, so they are never refundable and carry
 * no journal); debits take coins in the normal spending order and cannot go below zero.
 */
export async function adjustWallet(deps: WalletDeps, admin: StoredUser, userId: string, input: z.output<typeof adjustmentSchema>) {
  if (!USER_ID.test(userId)) throw walletNotFound();
  if (userId === admin.id) throw new ApiError(403, 'ADMIN_REQUIRED', 'You cannot adjust your own wallet.');
  const operationKey = `admin-adjustment:${input.idempotencyKey}`;
  return deps.finance.transaction(async (tx) => {
    const actor = await tx.lockUser(admin.id);
    if (actor === null || !isActiveAdmin(actor)) throw adminRequired();
    if ((await tx.lockUser(userId)) === null) throw walletNotFound();
    const coins = BigInt(input.coins);
    const reference = { referenceType: 'AdminAdjustment', referenceId: input.idempotencyKey, actorUserId: admin.id, reason: input.reason };
    const result =
      input.direction === 'CREDIT'
        ? await creditCoins(tx, { userId, operationKey, lines: [{ bucket: 'BONUS', coins, type: 'ADMIN_ADJUSTMENT' }], source: { type: 'AdminAdjustment', id: input.idempotencyKey }, ...reference })
        : await debitCoins(tx, { userId, operationKey, coins, type: 'ADMIN_ADJUSTMENT', ...reference });
    if (result.duplicate) {
      const delta = result.entries.reduce((sum, e) => sum + e.deltaCoins, ZERO);
      if (delta !== (input.direction === 'CREDIT' ? coins : -coins)) {
        throw new ApiError(409, 'WALLET_OPERATION_CONFLICT', 'This adjustment key was already used for a different adjustment.');
      }
    } else {
      await tx.appendAudit({
        actorId: admin.id,
        action: 'WALLET_ADJUSTED',
        entityType: 'CoinWallet',
        entityId: userId,
        newValues: { direction: input.direction, coins: input.coins, reason: input.reason, operationKey },
      });
      logger.info('Wallet adjusted by admin', { userId, direction: input.direction, adminUserId: admin.id });
    }
    return { duplicate: result.duplicate, ...toBalance(result.balance), entries: result.entries.map((entry) => toAdminEntry(entry)) };
  });
}
