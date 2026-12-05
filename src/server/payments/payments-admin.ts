import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import type { AdminAuditStore } from '@/server/admin/admin-audit';
import { toSafeNumber, type PaymentOrderRow, type PaymentStatus, type RefundStatus, type WebhookEventRow } from '@/server/finance/finance-types';
import type { StoredUser } from '@/server/users/user-store';
import { orderNotFound, requireProvider, type PaymentsDeps } from './payment-orders';
import { processProviderEvent, type EventOutcome } from './payment-events';
import { SandboxPaymentProvider, sandboxToolsOf, type SandboxTools } from './payment-provider';
import { runReconciliation } from './reconciliation';
import { toAdminRefund } from './refunds';

/** Admin views of orders, refunds and provider events, reconciliation, and the sandbox simulator. */

const ID = /^[a-z0-9]{1,64}$/;
const ORDER_STATUSES = ['CREATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'] as const;
const REFUND_STATUSES = ['REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'REJECTED'] as const;

function statusList<T extends string>(all: readonly T[]) {
  return z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '' || value === 'ALL') return undefined;
      const statuses = [...new Set(value.split(','))];
      if (statuses.some((s) => !(all as readonly string[]).includes(s))) {
        ctx.addIssue({ code: 'custom', message: `Unknown status. Use ALL or any of ${all.join(', ')}.` });
        return z.NEVER;
      }
      return statuses as T[];
    });
}

const paging = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

export const orderListQuerySchema = z.strictObject({ status: statusList<PaymentStatus>(ORDER_STATUSES), userId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional(), ...paging });
export const refundListQuerySchema = z.strictObject({ status: statusList<RefundStatus>(REFUND_STATUSES), ...paging });
export const eventListQuerySchema = z.strictObject({ errorsOnly: z.enum(['true', 'false']).optional(), paymentOrderId: z.string().regex(ID).optional(), ...paging });

export function toAdminOrder(order: PaymentOrderRow) {
  return {
    orderId: order.id,
    userId: order.userId,
    packageId: order.packageId,
    packageName: order.packageName,
    packageVersion: order.packageVersion,
    provider: order.provider,
    providerOrderId: order.providerOrderId,
    providerPaymentId: order.providerPaymentId,
    amountPaise: toSafeNumber(order.amountPaise),
    refundedPaise: toSafeNumber(order.refundedPaise),
    currency: order.currency,
    coins: toSafeNumber(order.purchasedCoins),
    bonusCoins: toSafeNumber(order.bonusCoins),
    status: order.status,
    failureReason: order.failureReason,
    expiresAt: order.expiresAt?.toISOString() ?? null,
    succeededAt: order.succeededAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
  };
}

function toAdminEvent(event: WebhookEventRow) {
  return {
    eventRowId: event.id,
    provider: event.provider,
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    payload: event.payload,
    signatureVerified: event.signatureVerified,
    processedAt: event.processedAt?.toISOString() ?? null,
    processingError: event.processingError,
    paymentOrderId: event.paymentOrderId,
    receivedAt: event.createdAt.toISOString(),
  };
}

const pageOf = (q: { page: number; pageSize: number }) => ({ limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
const pageResult = <T>(items: T[], total: number, q: { page: number; pageSize: number }) => ({ items, page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) });

export async function listOrders(deps: PaymentsDeps, query: z.output<typeof orderListQuerySchema>) {
  const { rows, total } = await deps.finance.listOrders({ statuses: query.status, userId: query.userId, ...pageOf(query) });
  return pageResult(rows.map(toAdminOrder), total, query);
}

/** One order with its refunds, provider events, journals and coin lots. */
export async function getOrder(deps: PaymentsDeps, orderId: string) {
  if (!ID.test(orderId)) throw orderNotFound();
  const order = await deps.finance.findOrder(orderId);
  if (order === null) throw orderNotFound();
  const refunds = (await deps.finance.listRefunds({ paymentOrderId: order.id, limit: 100, offset: 0 })).rows;
  const events = (await deps.finance.listEvents({ paymentOrderId: order.id, limit: 100, offset: 0 })).rows;
  const journals = [
    ...(await deps.finance.listJournals('PaymentOrder', [order.id])),
    ...(await deps.finance.listJournals('Refund', refunds.map((r) => r.id))),
  ];
  return {
    order: toAdminOrder(order),
    refunds: refunds.map(toAdminRefund),
    events: events.map(toAdminEvent),
    journals: journals.map((j) => ({
      journalId: j.id,
      idempotencyKey: j.idempotencyKey,
      sourceType: j.sourceType,
      sourceId: j.sourceId,
      description: j.description,
      createdAt: j.createdAt.toISOString(),
      lines: j.lines.map((l) => ({ accountCode: l.accountCode, debitPaise: toSafeNumber(l.debitPaise), creditPaise: toSafeNumber(l.creditPaise) })),
    })),
  };
}

export async function listRefunds(deps: PaymentsDeps, query: z.output<typeof refundListQuerySchema>) {
  const { rows, total } = await deps.finance.listRefunds({ statuses: query.status, ...pageOf(query) });
  return pageResult(rows.map(toAdminRefund), total, query);
}

export async function listEvents(deps: PaymentsDeps, query: z.output<typeof eventListQuerySchema>) {
  const { rows, total } = await deps.finance.listEvents({ errorsOnly: query.errorsOnly === 'true', paymentOrderId: query.paymentOrderId, ...pageOf(query) });
  return pageResult(rows.map(toAdminEvent), total, query);
}

export async function reconcile(deps: PaymentsDeps & { audit: AdminAuditStore }, admin: StoredUser) {
  const report = await runReconciliation(deps);
  await deps.audit.record({
    actorId: admin.id,
    action: 'PAYMENT_RECONCILIATION_RUN',
    entityType: 'PaymentOrder',
    entityId: 'reconciliation',
    newValues: {
      ordersChecked: report.ordersChecked,
      ordersCredited: report.ordersCredited,
      ordersCancelled: report.ordersCancelled,
      refundsSettled: report.refundsSettled,
      holdsReleased: report.holdsReleased,
      integrityIssues: report.integrityIssues.length,
    },
  });
  return report;
}

// ---------------------------------------------------------------------------
// Sandbox simulator (sandbox provider only)
// ---------------------------------------------------------------------------

export const sandboxEventSchema = z.strictObject({
  kind: z.enum(['payment.captured', 'payment.failed', 'refund.processed', 'refund.failed']),
  /** The payment order (payment events) or refund (refund events) the event is about. */
  targetId: z.string().regex(ID),
  /** Defaults to the order's or refund's own amount; set it to simulate a mismatch. */
  amountPaise: z.number().int().min(1).max(100_000_000).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
});

/** The sandbox provider when simulation is allowed; null otherwise. */
export function simulatingProvider(deps: PaymentsDeps & { sandboxTools?: SandboxTools }): SandboxPaymentProvider | null {
  const provider = deps.provider();
  return sandboxToolsOf(deps).simulatorAllowed && provider instanceof SandboxPaymentProvider ? provider : null;
}

/** The body of a sandbox payment event for an order, as the provider would send it. */
export function sandboxPaymentEvent(
  order: PaymentOrderRow,
  kind: 'payment.captured' | 'payment.failed',
  overrides: { amountPaise?: number; currency?: string } = {},
): Record<string, unknown> {
  if (order.providerOrderId === null) throw orderNotFound();
  return {
    kind,
    eventId: `sbx_evt_${randomUUID().replace(/-/g, '')}`,
    providerOrderId: order.providerOrderId,
    providerPaymentId: `sbx_pay_${order.id}`,
    amountPaise: overrides.amountPaise ?? Number(order.amountPaise),
    currency: overrides.currency ?? order.currency,
    ...(kind === 'payment.failed' ? { failureCode: 'SANDBOX_DECLINED' } : {}),
  };
}

/** Signs an event body, verifies it exactly as the webhook route does, and processes it. */
export async function deliverSandboxEvent(deps: PaymentsDeps, provider: SandboxPaymentProvider, body: Record<string, unknown>, at: Date): Promise<EventOutcome> {
  const signed = provider.sign(body, at);
  const verification = provider.verifyWebhook(signed.body, signed.headers, at);
  if (!verification.ok) throw new Error('Sandbox signing failed');
  return processProviderEvent(deps, provider, verification.event, true);
}

/**
 * Simulates the sandbox provider sending a signed event, through the same signature check and
 * processing as a real webhook. Only for the sandbox provider, never in production; no money moves.
 */
export async function simulateSandboxEvent(deps: PaymentsDeps & { sandboxTools?: SandboxTools }, admin: StoredUser, input: z.output<typeof sandboxEventSchema>) {
  requireProvider(deps);
  const provider = simulatingProvider(deps);
  if (provider === null) throw new ApiError(404, 'PAYMENTS_DISABLED', 'The sandbox simulator is only available with the sandbox provider outside production.');
  const at = deps.now?.() ?? new Date();
  let body: Record<string, unknown>;
  if (input.kind === 'payment.captured' || input.kind === 'payment.failed') {
    const order = await deps.finance.findOrder(input.targetId);
    if (order === null || order.providerOrderId === null) throw orderNotFound();
    body = sandboxPaymentEvent(order, input.kind, { amountPaise: input.amountPaise, currency: input.currency });
  } else {
    const refund = await findRefund(deps, input.targetId);
    if (refund === null || refund.refund.providerRefundId === null) throw new ApiError(404, 'PAYMENT_ORDER_NOT_FOUND', 'Refund not found or not yet sent to the provider.');
    body = {
      kind: input.kind,
      eventId: `sbx_evt_${randomUUID().replace(/-/g, '')}`,
      providerRefundId: refund.refund.providerRefundId,
      providerPaymentId: refund.order.providerPaymentId,
      amountPaise: input.amountPaise ?? Number(refund.refund.amountPaise),
      currency: input.currency ?? refund.order.currency,
      ...(input.kind === 'refund.failed' ? { failureCode: 'SANDBOX_REFUND_FAILED' } : {}),
    };
  }
  const result = await deliverSandboxEvent(deps, provider, body, at);
  logger.info('Sandbox payment event simulated', { kind: input.kind, adminUserId: admin.id });
  return { eventId: body.eventId as string, ...result };
}

async function findRefund(deps: PaymentsDeps, refundId: string) {
  const refund = await deps.finance.findRefund(refundId);
  if (refund === null) return null;
  const order = await deps.finance.findOrder(refund.paymentOrderId);
  return order === null ? null : { refund, order };
}
