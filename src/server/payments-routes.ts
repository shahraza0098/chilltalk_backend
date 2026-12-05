import { requireClerkSession, requireClerkUserId } from '@/lib/auth';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { prismaFinanceStore } from '@/server/finance/finance-store';
import { createAdminPaymentHandlers, createCustomerPaymentHandlers, createPaymentWebhookHandler } from '@/server/payments/payments-handlers';
import { paymentProviderFromEnv, sandboxToolsFromEnv, type PaymentProvider } from '@/server/payments/payment-provider';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';

/**
 * Production wiring for the coin wallet, packages, payments and refunds (Step 14). The provider
 * comes from the environment (see `paymentProviderFromEnv`): with none configured, purchases and
 * refunds answer 503 PAYMENTS_DISABLED and wallet reads keep working.
 */
let resolved: PaymentProvider | null | undefined;
function provider(): PaymentProvider | null {
  if (resolved === undefined) resolved = paymentProviderFromEnv(process.env).provider;
  return resolved;
}

const deps = {
  store: prismaUserStore,
  clerk: clerkUserGateway,
  finance: prismaFinanceStore,
  provider,
  sandboxTools: sandboxToolsFromEnv(process.env),
  requireClerkUserId,
};

export const customerPaymentHandlers = createCustomerPaymentHandlers(deps);
export const paymentWebhookHandler = createPaymentWebhookHandler(deps);
export const adminPaymentHandlers = createAdminPaymentHandlers({ ...deps, audit: prismaAdminAuditStore, requireSession: requireClerkSession });
