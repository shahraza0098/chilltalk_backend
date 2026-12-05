import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import type { AdminAuditStore } from '@/server/admin/admin-audit';
import { adjustmentSchema, adjustWallet, getMyWallet, getWalletForAdmin, listMyTransactions, listWalletLedgerForAdmin, pageQuerySchema } from '@/server/wallet/wallet';
import {
  createPackage,
  createPackageSchema,
  listPackagesForAdmin,
  listPackagesForSale,
  packageListQuerySchema,
  updatePackage,
  updatePackageSchema,
} from './packages';
import { simulateCheckoutSchema, simulateMyCheckout } from './dummy-payments';
import { createOrderSchema, createPaymentOrder, getMyPaymentOrder, type PaymentsDeps } from './payment-orders';
import { receiveWebhook } from './payment-events';
import {
  eventListQuerySchema,
  getOrder,
  listEvents,
  listOrders,
  listRefunds,
  orderListQuerySchema,
  reconcile,
  refundListQuerySchema,
  sandboxEventSchema,
  simulateSandboxEvent,
} from './payments-admin';
import { refundRequestSchema, requestRefund } from './refunds';

export const MAX_PAYMENTS_BODY_BYTES = 4 * 1024;

type Params<K extends string> = { params: Promise<Record<K, string>> };
const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

/** Customer wallet and purchase handlers. The customer is always the Clerk session's user. */
export function createCustomerPaymentHandlers(deps: PaymentsDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async wallet(): Promise<Response> {
      try {
        return jsonData(await getMyWallet(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/wallet/me');
      }
    },
    async transactions(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        return jsonData(await listMyTransactions(deps, clerkUserId, parseInput(pageQuerySchema, query(request))));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/wallet/transactions');
      }
    },
    async packages(): Promise<Response> {
      try {
        await deps.requireClerkUserId();
        return jsonData(await listPackagesForSale(deps));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/wallet/packages');
      }
    },
    async createOrder(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(createOrderSchema, await readJsonBody(request, MAX_PAYMENTS_BODY_BYTES));
        return jsonData(await createPaymentOrder(deps, clerkUserId, input), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/payments/orders');
      }
    },
    async getOrder(_request: Request, { params }: Params<'orderId'>): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { orderId } = await params;
        return jsonData(await getMyPaymentOrder(deps, clerkUserId, orderId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/payments/orders/[orderId]');
      }
    },
    /** Development-only test checkout; 404 unless enabled (see dummy-payments.ts). */
    async simulateCheckout(request: Request, { params }: Params<'orderId'>): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { orderId } = await params;
        const input = parseInput(simulateCheckoutSchema, await readJsonBody(request, MAX_PAYMENTS_BODY_BYTES));
        return jsonData(await simulateMyCheckout(deps, clerkUserId, orderId, input));
      } catch (error) {
        return toErrorResponse(error, 'POST /api/payments/orders/[orderId]/test-checkout');
      }
    },
  };
}

/**
 * `POST /api/webhooks/payments/:provider`. Authenticated by the provider's signature, not a session.
 * 200 for processed and duplicate events, 503 when the order is not known yet (the provider retries),
 * 401 for a bad or stale signature.
 */
export function createPaymentWebhookHandler(deps: PaymentsDeps) {
  return async (request: Request, { params }: Params<'provider'>): Promise<Response> => {
    try {
      const { provider } = await params;
      const result = await receiveWebhook(deps, provider, request);
      if (result.outcome === 'RETRY') return Response.json({ error: { code: 'RETRY_LATER', message: 'Try again later.' } }, { status: 503 });
      return jsonData({ received: true, outcome: result.outcome });
    } catch (error) {
      return toErrorResponse(error, 'POST /api/webhooks/payments/[provider]');
    }
  };
}

/** Admin handlers for packages, wallets, orders, refunds, events and reconciliation. `requireAdmin` runs first. */
export function createAdminPaymentHandlers(deps: PaymentsDeps & AdminAccessDeps & { audit: AdminAuditStore }) {
  function admin<P extends string>(route: string, run: (request: Request, params: Record<P, string>, admin: Awaited<ReturnType<typeof requireAdmin>>) => Promise<unknown>, status = 200) {
    return async (request: Request, context?: Params<P>): Promise<Response> => {
      try {
        const user = await requireAdmin(deps);
        const params = context ? await context.params : ({} as Record<P, string>);
        return jsonData(await run(request, params, user), status);
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }
  const body = (request: Request) => readJsonBody(request, MAX_PAYMENTS_BODY_BYTES);

  return {
    listPackages: admin('GET /api/admin/coin-packages', async (request) => listPackagesForAdmin(deps, parseInput(packageListQuerySchema, query(request)))),
    createPackage: admin('POST /api/admin/coin-packages', async (request, _p, user) => createPackage(deps, user, parseInput(createPackageSchema, await body(request))), 201),
    updatePackage: admin<'packageId'>('PATCH /api/admin/coin-packages/[packageId]', async (request, p, user) =>
      updatePackage(deps, user, p.packageId, parseInput(updatePackageSchema, await body(request))),
    ),

    getWallet: admin<'userId'>('GET /api/admin/wallets/[userId]', async (_request, p) => getWalletForAdmin(deps, p.userId)),
    walletLedger: admin<'userId'>('GET /api/admin/wallets/[userId]/transactions', async (request, p) =>
      listWalletLedgerForAdmin(deps, p.userId, parseInput(pageQuerySchema, query(request))),
    ),
    adjustWallet: admin<'userId'>('POST /api/admin/wallets/[userId]/adjustments', async (request, p, user) =>
      adjustWallet(deps, user, p.userId, parseInput(adjustmentSchema, await body(request))),
    ),

    listOrders: admin('GET /api/admin/payments/orders', async (request) => listOrders(deps, parseInput(orderListQuerySchema, query(request)))),
    getOrder: admin<'orderId'>('GET /api/admin/payments/orders/[orderId]', async (_request, p) => getOrder(deps, p.orderId)),
    requestRefund: admin<'orderId'>('POST /api/admin/payments/orders/[orderId]/refunds', async (request, p, user) =>
      requestRefund(deps, user, p.orderId, parseInput(refundRequestSchema, await body(request))),
    201),
    listRefunds: admin('GET /api/admin/payments/refunds', async (request) => listRefunds(deps, parseInput(refundListQuerySchema, query(request)))),
    listEvents: admin('GET /api/admin/payments/webhook-events', async (request) => listEvents(deps, parseInput(eventListQuerySchema, query(request)))),
    reconcile: admin('POST /api/admin/payments/reconcile', async (_request, _p, user) => reconcile(deps, user)),
    sandboxEvent: admin('POST /api/admin/payments/sandbox/events', async (request, _p, user) =>
      simulateSandboxEvent(deps, user, parseInput(sandboxEventSchema, await body(request))),
    ),
  };
}
