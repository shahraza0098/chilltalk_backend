import type { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { describeError, logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import { CUSTOMER_COIN_LIABILITY, postJournal, providerClearing, transfer } from '@/server/finance/accounting';
import type { FinanceTx } from '@/server/finance/finance-store';
import { ceilDiv, toSafeNumber, ZERO, type PaymentOrderRow, type RefundRow } from '@/server/finance/finance-types';
import type { StoredUser } from '@/server/users/user-store';
import { restoreLots, reverseLots } from '@/server/wallet/wallet-ledger';
import { orderNotFound, requireProvider, type PaymentsDeps } from './payment-orders';
import type { PaymentProvider } from './payment-provider';
import type { refundRequestSchema } from './refund-rules';

// Validation lives in a dependency-free module so the admin console can check input with the same rules.
export { refundRequestSchema } from './refund-rules';

/**
 * Refunds (docs/adr/0010-refunds.md).
 *
 * Policy: a refund returns money only for coins of that purchase that are still unspent. When an
 * admin requests a refund, the matching paid coins (and the same share of that purchase's bonus
 * coins, as far as they remain) are taken back from the wallet immediately, so they cannot be spent
 * while the refund is pending. If the provider reports the refund failed, those coins are returned
 * to the same lots. A refund is SUCCEEDED only when the provider confirms it; only then is the
 * refund journal posted. Coins already spent, or held for a call in progress, cannot be refunded.
 */

const ID = /^[a-z0-9]{1,64}$/;
const now = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();

function notAllowed(message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(409, 'REFUND_NOT_ALLOWED', message, details);
}

export function toAdminRefund(refund: RefundRow) {
  return {
    refundId: refund.id,
    paymentOrderId: refund.paymentOrderId,
    amountPaise: toSafeNumber(refund.amountPaise),
    status: refund.status,
    providerRefundId: refund.providerRefundId,
    reason: refund.reason,
    requestedBy: refund.requestedBy,
    purchasedCoinsReversed: toSafeNumber(refund.purchasedCoinsReversed),
    bonusCoinsReversed: toSafeNumber(refund.bonusCoinsReversed),
    failureReason: refund.failureReason,
    settledAt: refund.settledAt?.toISOString() ?? null,
    createdAt: refund.createdAt.toISOString(),
  };
}

/** How much of an order can still be refunded, given refunds in flight and coins already spent. */
export async function refundableNow(tx: FinanceTx, order: PaymentOrderRow) {
  const inFlight = (await tx.listOrderRefunds(order.id))
    .filter((r) => r.status === 'REQUESTED' || r.status === 'PROCESSING')
    .reduce((sum, r) => sum + r.amountPaise, ZERO);
  const lots = await tx.listOrderLots(order.id);
  const purchasedLot = lots.find((l) => l.bucket === 'PURCHASED') ?? null;
  const bonusLot = lots.find((l) => l.bucket === 'BONUS') ?? null;
  const unspent = purchasedLot?.remainingCoins ?? ZERO;
  const byPaise = order.amountPaise - order.refundedPaise - inFlight;
  const byCoins = (unspent * order.amountPaise) / order.purchasedCoins;
  return { maxPaise: byPaise < byCoins ? byPaise : byCoins, unspentCoins: unspent, purchasedLot, bonusLot };
}

/**
 * Requests a refund of `amountPaise` for a captured order. Reverses the matching coins at once and
 * submits the refund to the provider with our refund id as its idempotency key. Never reports the
 * refund as completed before the provider confirms it.
 */
export async function requestRefund(deps: PaymentsDeps, admin: StoredUser, orderId: string, input: z.output<typeof refundRequestSchema>) {
  const provider = requireProvider(deps);
  if (!ID.test(orderId)) throw orderNotFound();
  const idempotencyKey = `admin:${input.idempotencyKey}`;

  const refund = await deps.finance.transaction(async (tx) => {
    const actor = await tx.lockUser(admin.id);
    if (actor === null || !isActiveAdmin(actor)) throw adminRequired();
    const order = await tx.lockOrder(orderId);
    if (order === null) throw orderNotFound();

    const existing = await tx.findRefundByKey(idempotencyKey);
    if (existing !== null) {
      if (existing.paymentOrderId !== order.id || existing.amountPaise !== BigInt(input.amountPaise)) {
        throw new ApiError(409, 'REFUND_CONFLICT', 'This refund key was already used for a different refund.');
      }
      return existing;
    }
    if (order.status !== 'SUCCEEDED' && order.status !== 'PARTIALLY_REFUNDED') {
      throw notAllowed('Only a paid order can be refunded.', { status: order.status });
    }
    if (order.providerPaymentId === null || order.provider !== provider.name) {
      throw notAllowed('This payment cannot be refunded through the configured provider.', { provider: order.provider });
    }

    const amount = BigInt(input.amountPaise);
    const { maxPaise, unspentCoins, purchasedLot, bonusLot } = await refundableNow(tx, order);
    if (amount > maxPaise) {
      throw notAllowed('The refund is larger than what remains refundable for unspent coins.', {
        maxRefundablePaise: toSafeNumber(maxPaise < ZERO ? ZERO : maxPaise),
        unspentCoins: toSafeNumber(unspentCoins),
      });
    }
    const purchased = ceilDiv(amount * order.purchasedCoins, order.amountPaise);
    const bonusShare = order.bonusCoins === ZERO ? ZERO : ceilDiv(order.bonusCoins * purchased, order.purchasedCoins);
    const bonus = bonusLot === null ? ZERO : bonusLot.remainingCoins < bonusShare ? bonusLot.remainingCoins : bonusShare;

    const created = await tx.insertRefund({
      paymentOrderId: order.id,
      amountPaise: amount,
      reason: input.reason,
      status: 'REQUESTED',
      idempotencyKey,
      requestedBy: admin.id,
      purchasedCoinsReversed: purchased,
      bonusCoinsReversed: bonus,
    });
    await reverseLots(tx, {
      userId: order.userId,
      operationKey: `refund:${created.id}`,
      takes: [
        { lot: purchasedLot!, coins: purchased },
        ...(bonusLot !== null && bonus > ZERO ? [{ lot: bonusLot, coins: bonus }] : []),
      ],
      referenceType: 'Refund',
      referenceId: created.id,
      actorUserId: admin.id,
      reason: input.reason,
    });
    await tx.appendAudit({
      actorId: admin.id,
      action: 'REFUND_REQUESTED',
      entityType: 'PaymentOrder',
      entityId: order.id,
      newValues: {
        refundId: created.id,
        amountPaise: toSafeNumber(amount),
        purchasedCoinsReversed: toSafeNumber(purchased),
        bonusCoinsReversed: toSafeNumber(bonus),
        reason: input.reason,
        customerUserId: order.userId,
      },
    });
    return created;
  });

  if (refund.status !== 'REQUESTED' || refund.providerRefundId !== null) return toAdminRefund(refund);
  return toAdminRefund(await submitRefund(deps, provider, refund.id, now(deps)));
}

/**
 * Sends a REQUESTED refund to the provider. If the provider cannot be reached the refund stays
 * REQUESTED: the request may or may not have arrived, so reconciliation retries it with the same
 * idempotency key rather than marking it failed and returning the coins.
 */
export async function submitRefund(deps: PaymentsDeps, provider: PaymentProvider, refundId: string, at: Date): Promise<RefundRow> {
  const pending = await deps.finance.transaction(async (tx) => {
    const refund = await tx.lockRefund(refundId);
    if (refund === null) throw new Error(`Refund ${refundId} not found`);
    const order = await tx.lockOrder(refund.paymentOrderId);
    return { refund, order };
  });
  const { refund, order } = pending;
  if (refund.status !== 'REQUESTED' || order === null || order.providerPaymentId === null) return refund;

  let result;
  try {
    result = await provider.createRefund({ providerPaymentId: order.providerPaymentId, amountPaise: refund.amountPaise, idempotencyKey: refund.id });
  } catch (error) {
    logger.error('Payment provider refund request failed; will retry', { refundId: refund.id, provider: provider.name, ...describeError(error) });
    return deps.finance.transaction(async (tx) => {
      await tx.lockOrder(order.id);
      const locked = await tx.lockRefund(refund.id);
      if (locked === null || locked.status !== 'REQUESTED') return locked ?? refund;
      return tx.updateRefund(refund.id, { failureReason: 'PROVIDER_UNREACHABLE_RETRYING' });
    });
  }

  return deps.finance.transaction(async (tx) => {
    const lockedOrder = await tx.lockOrder(order.id);
    const locked = await tx.lockRefund(refund.id);
    if (lockedOrder === null || locked === null || locked.status !== 'REQUESTED') return locked ?? refund;
    const processing = await tx.updateRefund(refund.id, { status: 'PROCESSING', providerRefundId: result.providerRefundId, failureReason: null });
    if (result.status === 'SUCCEEDED') await applyRefundSucceeded(tx, lockedOrder, processing, at);
    if (result.status === 'FAILED') await applyRefundFailed(tx, lockedOrder, processing, 'PROVIDER_REJECTED', at);
    return (await tx.lockRefund(refund.id)) ?? processing;
  });
}

export type RefundSettlementError = 'REFUND_SUCCEEDED_AFTER_FAILURE' | 'REFUND_FAILED_AFTER_SUCCESS';

/** Provider-confirmed success: posts the refund journal and updates the order. Idempotent. */
export async function applyRefundSucceeded(tx: FinanceTx, order: PaymentOrderRow, refund: RefundRow, at: Date): Promise<RefundSettlementError | null> {
  if (refund.status === 'SUCCEEDED') return null;
  // Coins were already returned to the customer; the money left too. Needs a person.
  if (refund.status === 'FAILED' || refund.status === 'REJECTED') return 'REFUND_SUCCEEDED_AFTER_FAILURE';
  await postJournal(
    tx,
    { idempotencyKey: `refund:${refund.id}`, sourceType: 'Refund', sourceId: refund.id, description: 'Coin purchase refunded' },
    transfer(CUSTOMER_COIN_LIABILITY, providerClearing(order.provider), refund.amountPaise),
  );
  await tx.updateRefund(refund.id, { status: 'SUCCEEDED', settledAt: at, failureReason: null });
  const refunded = order.refundedPaise + refund.amountPaise;
  await tx.updateOrder(order.id, { refundedPaise: refunded, status: refunded === order.amountPaise ? 'REFUNDED' : 'PARTIALLY_REFUNDED' });
  logger.info('Refund succeeded', { refundId: refund.id, paymentOrderId: order.id });
  return null;
}

/** Provider-confirmed failure: returns the reversed coins to the same lots. Idempotent. */
export async function applyRefundFailed(tx: FinanceTx, order: PaymentOrderRow, refund: RefundRow, failureCode: string | null, at: Date): Promise<RefundSettlementError | null> {
  if (refund.status === 'FAILED' || refund.status === 'REJECTED') return null;
  if (refund.status === 'SUCCEEDED') return 'REFUND_FAILED_AFTER_SUCCESS';
  const lots = await tx.listOrderLots(order.id);
  const gives = [
    { lot: lots.find((l) => l.bucket === 'PURCHASED'), coins: refund.purchasedCoinsReversed },
    { lot: lots.find((l) => l.bucket === 'BONUS'), coins: refund.bonusCoinsReversed },
  ].filter((g): g is { lot: NonNullable<typeof g.lot>; coins: bigint } => g.lot !== undefined && g.coins > ZERO);
  if (gives.length > 0) {
    await restoreLots(tx, { userId: order.userId, operationKey: `refund-restore:${refund.id}`, gives, referenceType: 'Refund', referenceId: refund.id });
  }
  await tx.updateRefund(refund.id, { status: 'FAILED', settledAt: at, failureReason: failureCode ?? 'PROVIDER_FAILED' });
  logger.warn('Refund failed; coins returned', { refundId: refund.id, paymentOrderId: order.id });
  return null;
}
