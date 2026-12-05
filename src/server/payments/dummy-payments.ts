import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { requireCustomer } from '@/server/discovery/discovery';
import type { EventOutcome } from './payment-events';
import { DUMMY_CHECKOUT_OUTCOMES, orderNotFound, toCustomerOrder, type PaymentsDeps } from './payment-orders';
import { DUMMY_PAYMENT_NOTICE, sandboxToolsOf } from './payment-provider';
import { deliverSandboxEvent, sandboxPaymentEvent, simulatingProvider } from './payments-admin';

/**
 * The customer's test checkout (development and testing only). It lets the app run the whole
 * purchase flow without money: the customer creates a normal order for a real package, then asks
 * the server to act as the sandbox provider for that one order. Nothing here credits coins
 * directly: SUCCESS and DUPLICATE_WEBHOOK build a provider event from the order's own amount and
 * currency, sign it with the sandbox secret, verify the signature exactly as the webhook route does
 * and hand it to the same `processProviderEvent` (idempotent per event id; coins once per order).
 *
 * Refused (404) unless ENABLE_DUMMY_PAYMENTS=true, NODE_ENV is not production and the configured
 * provider is the sandbox. The client sends only an outcome: never a package, an amount or coins.
 *
 *   SUCCESS            a signed payment.captured event
 *   FAILED             a signed payment.failed event
 *   CANCELLED          the customer closed the checkout: the order is cancelled, no event
 *   DELAYED            nothing yet: the order stays PENDING (the app shows "confirming") until
 *                      SUCCESS is sent later, as when the provider's webhook arrives late
 *   DUPLICATE_WEBHOOK  the same signed payment.captured event delivered twice
 */

export const simulateCheckoutSchema = z.strictObject({ outcome: z.enum(DUMMY_CHECKOUT_OUTCOMES) });

const ID = /^[a-z0-9]{1,64}$/;

function disabled(): ApiError {
  return new ApiError(404, 'DUMMY_PAYMENTS_DISABLED', 'Test payments are not available.');
}

export async function simulateMyCheckout(deps: PaymentsDeps, clerkUserId: string, orderId: string, input: z.output<typeof simulateCheckoutSchema>) {
  const tools = sandboxToolsOf(deps);
  const provider = simulatingProvider(deps);
  if (!tools.dummyCheckout || provider === null) throw disabled();
  const customer = await requireCustomer(deps, clerkUserId);
  if (!ID.test(orderId)) throw orderNotFound();
  const order = await deps.finance.findOrder(orderId);
  if (order === null || order.userId !== customer.id) throw orderNotFound();
  if (order.provider !== provider.name || order.providerOrderId === null) throw orderNotFound();
  if (order.status !== 'PENDING') {
    throw new ApiError(409, 'PAYMENT_ORDER_CONFLICT', 'This order is no longer waiting for payment.', { status: order.status });
  }

  const at = deps.now?.() ?? new Date();
  const webhooks: EventOutcome[] = [];
  switch (input.outcome) {
    case 'SUCCESS':
      webhooks.push(await deliverSandboxEvent(deps, provider, sandboxPaymentEvent(order, 'payment.captured'), at));
      break;
    case 'FAILED':
      webhooks.push(await deliverSandboxEvent(deps, provider, sandboxPaymentEvent(order, 'payment.failed'), at));
      break;
    case 'DUPLICATE_WEBHOOK': {
      const event = sandboxPaymentEvent(order, 'payment.captured');
      webhooks.push(await deliverSandboxEvent(deps, provider, event, at));
      webhooks.push(await deliverSandboxEvent(deps, provider, event, at));
      break;
    }
    case 'CANCELLED':
      await deps.finance.transaction(async (tx) => {
        const locked = await tx.lockOrder(order.id);
        if (locked?.status === 'PENDING') await tx.updateOrder(order.id, { status: 'CANCELLED', failureReason: 'CANCELLED_BY_CUSTOMER' });
      });
      break;
    case 'DELAYED':
      break;
  }

  logger.info('Test checkout simulated', { paymentOrderId: order.id, outcome: input.outcome });
  const latest = (await deps.finance.findOrder(order.id))!;
  return {
    outcome: input.outcome,
    notice: DUMMY_PAYMENT_NOTICE,
    webhooks: webhooks.map((w) => w.outcome),
    order: toCustomerOrder(latest, provider, tools),
  };
}
