import { ApiError } from '@/lib/api/response';
import { isUniqueViolation } from '@/lib/db-errors';
import { logger } from '@/lib/logger';
import type { WebhookEventRow } from '@/server/finance/finance-types';
import { applyPaymentCaptured, applyPaymentFailed, type PaymentsDeps } from './payment-orders';
import type { PaymentProvider, ProviderEvent } from './payment-provider';
import { applyRefundFailed, applyRefundSucceeded } from './refunds';

/**
 * Processing of provider events, from a verified webhook or from the provider's API during
 * reconciliation. Each (provider, event id) is processed at most once: the event row and its
 * effects commit together, so a duplicate or replay finds the row and changes nothing. An event
 * whose order or refund is not known yet is not stored, so the provider retries it later.
 */

export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;

export type EventOutcome =
  | { outcome: 'PROCESSED'; error: string | null }
  | { outcome: 'DUPLICATE' }
  /** The order or refund is not known yet; the provider should retry. */
  | { outcome: 'RETRY' };

class RetryLater extends Error {}

const now = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();

/** What is stored for an event: identifiers, amounts and status only, never raw provider data. */
function normalized(event: ProviderEvent): WebhookEventRow['payload'] {
  const base = { kind: event.kind, amountPaise: Number(event.amountPaise), currency: event.currency, occurredAt: event.occurredAt.toISOString(), failureCode: event.failureCode };
  return 'providerOrderId' in event
    ? { ...base, providerOrderId: event.providerOrderId, providerPaymentId: event.providerPaymentId }
    : { ...base, providerRefundId: event.providerRefundId, providerPaymentId: event.providerPaymentId };
}

export async function processProviderEvent(
  deps: PaymentsDeps,
  provider: PaymentProvider,
  event: ProviderEvent,
  signatureVerified: boolean,
): Promise<EventOutcome> {
  const at = now(deps);
  try {
    return await deps.finance.transaction(async (tx): Promise<EventOutcome> => {
      if (await tx.eventExists(provider.name, event.eventId)) return { outcome: 'DUPLICATE' };
      const eventRowId = await tx.insertEvent({
        provider: provider.name,
        providerEventId: event.eventId,
        eventType: event.kind,
        payload: normalized(event),
        signatureVerified,
      });

      let error: string | null = null;
      let paymentOrderId: string | null = null;
      if ('providerOrderId' in event) {
        const order = await tx.lockOrderByProviderOrderId(event.providerOrderId);
        if (order === null) throw new RetryLater();
        paymentOrderId = order.id;
        if (event.kind === 'payment.captured') {
          ({ error } = await applyPaymentCaptured(
            tx,
            order,
            { provider: provider.name, providerPaymentId: event.providerPaymentId, amountPaise: event.amountPaise, currency: event.currency },
            at,
          ));
        } else {
          await applyPaymentFailed(tx, order, event.failureCode);
        }
      } else {
        const found = await tx.findRefundByProviderRefundId(event.providerRefundId);
        if (found === null) throw new RetryLater();
        const order = await tx.lockOrder(found.paymentOrderId);
        const refund = await tx.lockRefund(found.id);
        if (order === null || refund === null) throw new RetryLater();
        paymentOrderId = order.id;
        if (event.amountPaise !== refund.amountPaise || event.currency !== order.currency || event.providerPaymentId !== order.providerPaymentId) {
          error = 'REFUND_MISMATCH';
        } else if (event.kind === 'refund.processed') {
          error = await applyRefundSucceeded(tx, order, refund, at);
        } else {
          error = await applyRefundFailed(tx, order, refund, event.failureCode, at);
        }
      }
      await tx.updateEvent(eventRowId, { processedAt: at, processingError: error, paymentOrderId });
      if (error !== null) logger.warn('Payment event needs attention', { provider: provider.name, eventType: event.kind, paymentOrderId, error });
      return { outcome: 'PROCESSED', error };
    });
  } catch (caught) {
    if (caught instanceof RetryLater) {
      logger.warn('Payment event for an unknown order or refund; asking the provider to retry', { provider: provider.name, eventType: event.kind });
      return { outcome: 'RETRY' };
    }
    // The same event delivered twice at once: the other delivery stored it.
    if (isUniqueViolation(caught)) return { outcome: 'DUPLICATE' };
    throw caught;
  }
}

async function readRawBody(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The webhook endpoint body: the signature is verified over the exact raw bytes before anything is
 * parsed or stored. Unsigned, badly signed or stale requests are refused and not stored.
 */
export async function receiveWebhook(deps: PaymentsDeps, providerName: string, request: Request): Promise<EventOutcome> {
  const provider = deps.provider();
  if (provider === null || provider.name !== providerName) throw new ApiError(404, 'PAYMENTS_DISABLED', 'Unknown payment provider.');
  const raw = await readRawBody(request, MAX_WEBHOOK_BODY_BYTES);
  const verification = provider.verifyWebhook(raw, request.headers, now(deps));
  if (!verification.ok) {
    logger.warn('Payment webhook rejected', { provider: provider.name, reason: verification.reason });
    throw new ApiError(401, 'WEBHOOK_REJECTED', 'Invalid webhook signature.');
  }
  return processProviderEvent(deps, provider, verification.event, true);
}
