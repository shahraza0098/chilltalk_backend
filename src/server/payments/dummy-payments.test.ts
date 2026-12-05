import { beforeEach, describe, expect, it } from 'vitest';
import { createFinanceWorld, type FinanceWorld } from '@/server/finance/testing/finance-fixtures';
import { createAdminPaymentHandlers, createCustomerPaymentHandlers } from './payments-handlers';
import { DUMMY_PAYMENT_NOTICE, sandboxToolsFromEnv, type SandboxTools } from './payment-provider';

const json = (body?: unknown) =>
  new Request('https://app.test/x', { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const p = <T extends Record<string, string>>(values: T) => ({ params: Promise.resolve(values) });
const read = async (pending: Response | Promise<Response>) => {
  const res = await pending;
  return { status: res.status, body: await res.json() };
};

const ENABLED: SandboxTools = { simulatorAllowed: true, dummyCheckout: true };

describe('test checkout (dummy payments)', () => {
  let w: FinanceWorld;
  let customer: ReturnType<FinanceWorld['user']>;
  let api: ReturnType<typeof createCustomerPaymentHandlers>;

  const handlers = (tools: SandboxTools) => createCustomerPaymentHandlers({ ...w.deps, sandboxTools: tools });
  const createOrder = async (key = `checkout-${Math.random().toString(36).slice(2, 12)}`) => {
    const pkg = (await w.finance.listPackages({ statuses: ['ACTIVE'] }))[0]!;
    return (await read(api.createOrder(json({ packageId: pkg.id, idempotencyKey: key })))).body.data;
  };
  const simulate = (orderId: string, outcome: string, with_ = api) => read(with_.simulateCheckout(json({ outcome }), p({ orderId })));
  const wallet = async () => {
    const row = await w.finance.findWallet(customer.id);
    return row === null ? null : { paid: Number(row.purchasedCoins), bonus: Number(row.bonusCoins) };
  };

  beforeEach(async () => {
    w = createFinanceWorld();
    customer = w.user({ name: 'Customer' });
    await w.seedPackage();
    api = handlers(ENABLED);
    w.signIn(customer);
  });

  describe('environment gate', () => {
    it('is on only with ENABLE_DUMMY_PAYMENTS=true outside production, never in production', () => {
      expect(sandboxToolsFromEnv({ NODE_ENV: 'development', ENABLE_DUMMY_PAYMENTS: 'true' })).toEqual({ simulatorAllowed: true, dummyCheckout: true });
      expect(sandboxToolsFromEnv({ NODE_ENV: 'test', ENABLE_DUMMY_PAYMENTS: 'true' })).toEqual({ simulatorAllowed: true, dummyCheckout: true });
      expect(sandboxToolsFromEnv({ NODE_ENV: 'development' }).dummyCheckout).toBe(false);
      expect(sandboxToolsFromEnv({ NODE_ENV: 'development', ENABLE_DUMMY_PAYMENTS: 'yes' }).dummyCheckout).toBe(false);
      for (const extra of [{}, { ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION: 'true' }]) {
        expect(sandboxToolsFromEnv({ NODE_ENV: 'production', ENABLE_DUMMY_PAYMENTS: 'true', ...extra })).toEqual({ simulatorAllowed: false, dummyCheckout: false });
      }
    });

    it('answers 404 and credits nothing when disabled, including a production deployment with the flag set', async () => {
      const { orderId } = await createOrder();
      for (const tools of [sandboxToolsFromEnv({ NODE_ENV: 'development' }), sandboxToolsFromEnv({ NODE_ENV: 'production', ENABLE_DUMMY_PAYMENTS: 'true' })]) {
        const res = await simulate(orderId, 'SUCCESS', handlers(tools));
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('DUMMY_PAYMENTS_DISABLED');
      }
      expect(await wallet()).toBeNull();
      expect(w.finance.snapshot().orders[0]).toMatchObject({ status: 'PENDING' });
    });

    it('refuses the admin sandbox simulator in production too', async () => {
      const { orderId } = await createOrder();
      const admin = w.admin();
      w.signIn(admin);
      const adminApi = createAdminPaymentHandlers({ ...w.deps, sandboxTools: sandboxToolsFromEnv({ NODE_ENV: 'production', ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION: 'true' }) });
      expect((await read(adminApi.sandboxEvent(json({ kind: 'payment.captured', targetId: orderId })))).status).toBe(404);
      expect(await wallet()).toBeNull();
    });

    it('needs the sandbox provider', async () => {
      const { orderId } = await createOrder();
      w.setProvider(null);
      expect((await simulate(orderId, 'SUCCESS')).status).toBe(404);
    });
  });

  describe('order view', () => {
    it('marks sandbox orders and offers the test checkout only while enabled and pending', async () => {
      const order = await createOrder('checkout-view-1');
      expect(order).toMatchObject({ status: 'PENDING', provider: 'sandbox', live: false, sandbox: true, testCheckout: { notice: DUMMY_PAYMENT_NOTICE } });
      expect(order.testCheckout.outcomes).toEqual(['SUCCESS', 'FAILED', 'CANCELLED', 'DELAYED', 'DUPLICATE_WEBHOOK']);
      const off = handlers(sandboxToolsFromEnv({ NODE_ENV: 'production', ENABLE_DUMMY_PAYMENTS: 'true' }));
      expect((await read(off.getOrder(json(), p({ orderId: order.orderId })))).body.data.testCheckout).toBeNull();
      await simulate(order.orderId, 'SUCCESS');
      expect((await read(api.getOrder(json(), p({ orderId: order.orderId })))).body.data).toMatchObject({ status: 'SUCCEEDED', sandbox: true, testCheckout: null });
    });
  });

  describe('outcomes', () => {
    it('SUCCESS: a signed, verified capture credits the package from the server (100 + 10 bonus) once', async () => {
      const { orderId } = await createOrder();
      const res = await simulate(orderId, 'SUCCESS');
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ outcome: 'SUCCESS', notice: DUMMY_PAYMENT_NOTICE, webhooks: ['PROCESSED'], order: { status: 'SUCCEEDED', credited: true, sandbox: true } });
      expect(await wallet()).toEqual({ paid: 100, bonus: 10 });
      // The event went through signature verification and the normal event log.
      expect(w.finance.snapshot().events).toEqual([expect.objectContaining({ provider: 'sandbox', eventType: 'payment.captured', signatureVerified: true })]);
      // Paying again is refused: the order is no longer waiting for payment.
      expect((await simulate(orderId, 'SUCCESS')).status).toBe(409);
      expect(await wallet()).toEqual({ paid: 100, bonus: 10 });
    });

    it('records test purchases against the sandbox clearing account and marks them in the wallet history', async () => {
      const { orderId } = await createOrder();
      await simulate(orderId, 'SUCCESS');
      const journals = await w.finance.listJournals('PaymentOrder', [orderId]);
      expect(journals).toHaveLength(1);
      expect(journals[0]!.lines.map((l) => l.accountCode).sort()).toEqual(['ASSET:PAYMENT_CLEARING:SANDBOX', 'LIABILITY:CUSTOMER_COINS']);
      const history = (await read(api.transactions(json()))).body.data.items;
      expect(history.map((i: { type: string; reference: unknown }) => [i.type, i.reference])).toEqual(
        expect.arrayContaining([
          ['PURCHASE', { type: 'PAYMENT_ORDER', id: orderId, sandbox: true }],
          ['BONUS_CREDIT', { type: 'PAYMENT_ORDER', id: orderId, sandbox: true }],
        ]),
      );
    });

    it('FAILED: the order fails and nothing is credited', async () => {
      const { orderId } = await createOrder();
      const res = await simulate(orderId, 'FAILED');
      expect(res.body.data).toMatchObject({ webhooks: ['PROCESSED'], order: { status: 'FAILED', credited: false } });
      expect(await wallet()).toBeNull();
    });

    it('CANCELLED: the order is cancelled without any provider event and nothing is credited', async () => {
      const { orderId } = await createOrder();
      const res = await simulate(orderId, 'CANCELLED');
      expect(res.body.data).toMatchObject({ webhooks: [], order: { status: 'CANCELLED', credited: false } });
      expect(w.finance.snapshot().orders[0]).toMatchObject({ failureReason: 'CANCELLED_BY_CUSTOMER' });
      expect(w.finance.snapshot().events).toEqual([]);
      expect(await wallet()).toBeNull();
    });

    it('DELAYED: nothing is credited until the late confirmation arrives', async () => {
      const { orderId } = await createOrder();
      const res = await simulate(orderId, 'DELAYED');
      expect(res.body.data).toMatchObject({ webhooks: [], order: { status: 'PENDING', credited: false } });
      expect(await wallet()).toBeNull();
      expect((await read(api.getOrder(json(), p({ orderId })))).body.data).toMatchObject({ status: 'PENDING', credited: false });
      expect((await simulate(orderId, 'SUCCESS')).body.data.order).toMatchObject({ status: 'SUCCEEDED', credited: true });
      expect(await wallet()).toEqual({ paid: 100, bonus: 10 });
    });

    it('DUPLICATE_WEBHOOK: the same signed event twice credits once', async () => {
      const { orderId } = await createOrder();
      const res = await simulate(orderId, 'DUPLICATE_WEBHOOK');
      expect(res.body.data).toMatchObject({ webhooks: ['PROCESSED', 'DUPLICATE'], order: { status: 'SUCCEEDED' } });
      expect(await wallet()).toEqual({ paid: 100, bonus: 10 });
      expect(w.finance.snapshot().events).toHaveLength(1);
      expect(w.finance.snapshot().ledger.filter((e) => e.type === 'PURCHASE')).toHaveLength(1);
    });
  });

  describe('what the app cannot do', () => {
    it('cannot send amounts, coins or a package, only an outcome', async () => {
      const { orderId } = await createOrder();
      for (const body of [{ outcome: 'SUCCESS', coins: 100000 }, { outcome: 'SUCCESS', amountPaise: 1 }, { outcome: 'SUCCESS', packageId: 'x' }, { outcome: 'GIFT' }, {}]) {
        expect((await read(api.simulateCheckout(json(body), p({ orderId })))).status).toBe(422);
      }
      expect(await wallet()).toBeNull();
    });

    it("cannot pay another customer's order or an unknown one", async () => {
      const { orderId } = await createOrder();
      w.signIn(w.user({ name: 'Other' }));
      expect((await simulate(orderId, 'SUCCESS')).status).toBe(404);
      expect((await simulate('nosuchorder', 'SUCCESS')).status).toBe(404);
      w.signIn(null);
      expect((await simulate(orderId, 'SUCCESS')).status).toBe(401);
      expect(await wallet()).toBeNull();
    });
  });
});
