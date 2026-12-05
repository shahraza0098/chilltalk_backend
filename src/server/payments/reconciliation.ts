import { describeError, logger } from '@/lib/logger';
import type { IntegrityIssue } from '@/server/finance/finance-store';
import { releaseHold } from '@/server/wallet/wallet-ledger';
import { requireProvider, type PaymentsDeps } from './payment-orders';
import { processProviderEvent } from './payment-events';
import { submitRefund } from './refunds';

/**
 * Reconciliation: brings our records in line with the provider when webhooks were missed, and
 * cleans up what expires. Safe to run repeatedly (every step is idempotent) and meant to run on a
 * schedule; admins can also trigger it.
 *
 *  - Open orders older than the grace period: ask the provider. A capture is applied through the
 *    same path as a webhook (credited once); an expired unpaid order is cancelled.
 *  - Refunds never accepted by the provider are resubmitted with the same idempotency key;
 *    processing refunds are checked and settled.
 *  - Coin holds past their expiry are released.
 *  - Wallet balances are compared with their ledger, lots and holds.
 */

export const RECONCILE_GRACE_MS = 5 * 60 * 1000;
const BATCH = 100;

export type ReconciliationReport = {
  ordersChecked: number;
  ordersCredited: number;
  ordersFailed: number;
  ordersCancelled: number;
  refundsResubmitted: number;
  refundsSettled: number;
  holdsReleased: number;
  providerErrors: number;
  integrityIssues: IntegrityIssue[];
};

export async function runReconciliation(deps: PaymentsDeps): Promise<ReconciliationReport> {
  const provider = requireProvider(deps);
  const at = deps.now?.() ?? new Date();
  const before = new Date(at.getTime() - RECONCILE_GRACE_MS);
  const report: ReconciliationReport = {
    ordersChecked: 0,
    ordersCredited: 0,
    ordersFailed: 0,
    ordersCancelled: 0,
    refundsResubmitted: 0,
    refundsSettled: 0,
    holdsReleased: 0,
    providerErrors: 0,
    integrityIssues: [],
  };

  for (const order of await deps.finance.listOpenOrders(before, BATCH)) {
    if (order.provider !== provider.name) continue;
    report.ordersChecked++;
    if (order.providerOrderId !== null) {
      try {
        const remote = await provider.fetchOrder(order.providerOrderId);
        if (remote.status !== 'PENDING') {
          const result = await processProviderEvent(
            deps,
            provider,
            {
              kind: remote.status === 'CAPTURED' ? 'payment.captured' : 'payment.failed',
              eventId: `reconcile:${remote.status === 'CAPTURED' ? 'capture' : 'failure'}:${order.id}`,
              providerOrderId: order.providerOrderId,
              providerPaymentId: remote.providerPaymentId,
              amountPaise: remote.amountPaise,
              currency: remote.currency,
              occurredAt: at,
              failureCode: remote.status === 'FAILED' ? 'RECONCILED_FAILURE' : null,
            },
            false,
          );
          if (result.outcome === 'PROCESSED' && result.error === null) {
            if (remote.status === 'CAPTURED') report.ordersCredited++;
            else report.ordersFailed++;
          }
          continue;
        }
      } catch (error) {
        report.providerErrors++;
        logger.error('Reconciliation could not fetch an order', { paymentOrderId: order.id, ...describeError(error) });
        continue;
      }
    }
    if (order.expiresAt !== null && order.expiresAt <= at) {
      const cancelled = await deps.finance.transaction(async (tx) => {
        const locked = await tx.lockOrder(order.id);
        if (locked === null || (locked.status !== 'CREATED' && locked.status !== 'PENDING')) return false;
        await tx.updateOrder(order.id, { status: 'CANCELLED', failureReason: locked.providerOrderId === null ? 'PROVIDER_ORDER_NOT_CREATED' : 'EXPIRED' });
        return true;
      });
      if (cancelled) report.ordersCancelled++;
    }
  }

  for (const refund of await deps.finance.listOpenRefunds(before, BATCH)) {
    try {
      if (refund.status === 'REQUESTED' && refund.providerRefundId === null) {
        const after = await submitRefund(deps, provider, refund.id, at);
        if (after.providerRefundId !== null) report.refundsResubmitted++;
      } else if (refund.status === 'PROCESSING' && refund.providerRefundId !== null) {
        const remote = await provider.fetchRefund(refund.providerRefundId);
        if (remote.status === 'PENDING') continue;
        const order = await deps.finance.findOrder(refund.paymentOrderId);
        if (order === null || order.providerPaymentId === null) continue;
        const result = await processProviderEvent(
          deps,
          provider,
          {
            kind: remote.status === 'SUCCEEDED' ? 'refund.processed' : 'refund.failed',
            eventId: `reconcile:refund:${refund.id}`,
            providerRefundId: refund.providerRefundId,
            providerPaymentId: order.providerPaymentId,
            amountPaise: refund.amountPaise,
            currency: order.currency,
            occurredAt: at,
            failureCode: remote.status === 'FAILED' ? 'RECONCILED_FAILURE' : null,
          },
          false,
        );
        if (result.outcome === 'PROCESSED') report.refundsSettled++;
      }
    } catch (error) {
      report.providerErrors++;
      logger.error('Reconciliation could not settle a refund', { refundId: refund.id, ...describeError(error) });
    }
  }

  for (const hold of await deps.finance.listExpiredHolds(at, BATCH)) {
    const wallet = await deps.finance.findWalletById(hold.walletId);
    if (wallet === null) continue;
    const released = await deps.finance.transaction(async (tx) => !(await releaseHold(tx, { userId: wallet.userId, holdKey: hold.holdKey })).duplicate);
    if (released) report.holdsReleased++;
  }

  report.integrityIssues = await deps.finance.checkIntegrity(500);
  if (report.integrityIssues.length > 0) logger.error('Wallet integrity issues found', { count: report.integrityIssues.length });
  logger.info('Payment reconciliation finished', {
    ordersChecked: report.ordersChecked,
    ordersCredited: report.ordersCredited,
    ordersCancelled: report.ordersCancelled,
    refundsSettled: report.refundsSettled,
    holdsReleased: report.holdsReleased,
    providerErrors: report.providerErrors,
  });
  return report;
}
