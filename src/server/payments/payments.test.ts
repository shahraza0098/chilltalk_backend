import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFinanceWorld, type FinanceWorld } from '@/server/finance/testing/finance-fixtures';
import { createAdminPaymentHandlers, createCustomerPaymentHandlers, createPaymentWebhookHandler } from './payments-handlers';
import { SandboxPaymentProvider, type ProviderOrderStatus, type ProviderRefundStatus } from './payment-provider';
import { runReconciliation } from './reconciliation';

const json = (body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'https://app.test/x') =>
  new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const p = <T extends Record<string, string>>(values: T) => ({ params: Promise.resolve(values) });
const read = async (pending: Response | Promise<Response>) => {
  const res = await pending;
  return { status: res.status, body: await res.json() };
};
const REASON = 'Customer reported an accidental duplicate purchase.';

describe('wallet, packages and payments', () => {
  let w: FinanceWorld;
  let customer: ReturnType<FinanceWorld['user']>;
  let admin: ReturnType<FinanceWorld['admin']>;
  let api: ReturnType<typeof createCustomerPaymentHandlers>;
  let adminApi: ReturnType<typeof createAdminPaymentHandlers>;
  let webhook: ReturnType<typeof createPaymentWebhookHandler>;

  const createOrder = (packageId: string, idempotencyKey = 'checkout-0001') => read(api.createOrder(json({ packageId, idempotencyKey })));
  const send = (event: Record<string, unknown>, at?: Date) => read(webhook(w.webhookRequest(event, at), p({ provider: 'sandbox' })));
  const order = (id: string) => w.finance.snapshot().orders.find((o) => o.id === id)!;
  const wallet = async (userId = customer.id) => {
    const row = await w.finance.findWallet(userId);
    return row === null ? null : { paid: Number(row.purchasedCoins), bonus: Number(row.bonusCoins), held: Number(row.heldCoins) };
  };
  const captured = (orderId: string, extra: Record<string, unknown> = {}) => ({
    kind: 'payment.captured',
    eventId: `evt_${Math.random().toString(36).slice(2)}`,
    providerOrderId: order(orderId).providerOrderId,
    providerPaymentId: `pay_${orderId}`,
    amountPaise: Number(order(orderId).amountPaise),
    currency: 'INR',
    ...extra,
  });
  /** Buys a package and delivers the provider's capture. */
  async function buy(packageId: string, key = `checkout-${Math.random().toString(36).slice(2, 12)}`) {
    w.signIn(customer);
    const created = await createOrder(packageId, key);
    await send(captured(created.body.data.orderId));
    return created.body.data.orderId as string;
  }

  beforeEach(() => {
    w = createFinanceWorld();
    customer = w.user({ name: 'Customer' });
    admin = w.admin();
    api = createCustomerPaymentHandlers(w.deps);
    adminApi = createAdminPaymentHandlers(w.deps);
    webhook = createPaymentWebhookHandler(w.deps);
  });

  describe('wallet and packages (customer)', () => {
    it('shows an empty wallet before any purchase and requires a session', async () => {
      w.signIn(customer);
      expect((await read(api.wallet())).body.data).toEqual({ availableCoins: 0, heldCoins: 0, paidCoins: 0, bonusCoins: 0, currency: 'COINS' });
      expect((await read(api.transactions(json()))).body.data).toMatchObject({ items: [], total: 0 });
      w.signIn(null);
      expect((await read(api.wallet())).status).toBe(401);
      expect((await read(api.packages())).status).toBe(401);
    });

    it('lists only active packages inside their sale window, in display order', async () => {
      const at = w.clock().getTime();
      await w.seedPackage({ name: 'Big', pricePaise: BigInt(49900), baseCoins: BigInt(600), sortOrder: 2 });
      await w.seedPackage({ name: 'Small', sortOrder: 1 });
      await w.seedPackage({ name: 'Draft', status: 'DRAFT' });
      await w.seedPackage({ name: 'Inactive', status: 'INACTIVE' });
      await w.seedPackage({ name: 'Future', effectiveFrom: new Date(at + 86_400_000) });
      await w.seedPackage({ name: 'Ended', effectiveUntil: new Date(at - 1) });
      w.signIn(customer);
      const { items } = (await read(api.packages())).body.data;
      expect(items.map((i: { name: string }) => i.name)).toEqual(['Small', 'Big']);
      expect(items[0]).toEqual({ packageId: expect.any(String), name: 'Small', description: null, pricePaise: 9900, currency: 'INR', coins: 100, bonusCoins: 10, totalCoins: 110 });
    });
  });

  describe('payment orders', () => {
    it('creates a pending order with a package snapshot and only public checkout data', async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      const { status, body } = await createOrder(pkg.id);
      expect(status).toBe(201);
      expect(body.data).toMatchObject({ status: 'PENDING', credited: false, packageName: 'Starter', amountPaise: 9900, coins: 100, bonusCoins: 10, provider: 'sandbox', live: false });
      expect(body.data.checkout).toEqual({ provider: 'sandbox', providerOrderId: expect.stringMatching(/^sbx_order_/), amountPaise: 9900, currency: 'INR', live: false });
      expect(JSON.stringify(body)).not.toMatch(/secret|userId|idempotencyKey/i);
      expect(order(body.data.orderId)).toMatchObject({ packageVersion: 1, packageName: 'Starter', amountPaise: BigInt(9900) });
      expect(await wallet()).toBeNull(); // nothing credited before the provider confirms
    });

    it('returns the same order for a retried checkout key, and refuses the key for another package', async () => {
      const pkg = await w.seedPackage();
      const other = await w.seedPackage({ name: 'Other' });
      w.signIn(customer);
      const first = await createOrder(pkg.id);
      const again = await createOrder(pkg.id);
      expect(again.body.data.orderId).toBe(first.body.data.orderId);
      expect((await createOrder(other.id)).status).toBe(409);
      const parallel = await Promise.all([createOrder(pkg.id, 'parallel-0001'), createOrder(pkg.id, 'parallel-0001')]);
      expect(parallel[0].body.data.orderId).toBe(parallel[1].body.data.orderId);
      expect(w.finance.snapshot().orders).toHaveLength(2);
    });

    it('refuses packages not on sale, unknown packages, restricted customers and disabled payments', async () => {
      const draft = await w.seedPackage({ status: 'DRAFT' });
      w.signIn(customer);
      expect((await createOrder(draft.id)).body.error.code).toBe('PACKAGE_UNAVAILABLE');
      expect((await createOrder('nosuchpackage')).status).toBe(404);
      expect((await read(api.createOrder(json({ packageId: draft.id, idempotencyKey: 'x' })))).status).toBe(422);
      const pkg = await w.seedPackage();
      w.signIn(w.user({ status: 'BLOCKED' }));
      expect((await createOrder(pkg.id)).status).toBe(403);
      w.signIn(customer);
      w.setProvider(null);
      expect((await createOrder(pkg.id)).body.error.code).toBe('PAYMENTS_DISABLED');
    });

    it('rate-limits purchase attempts', async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      for (let i = 0; i < 20; i++) expect((await createOrder(pkg.id, `attempt-${String(i).padStart(4, '0')}`)).status).toBe(201);
      expect((await createOrder(pkg.id, 'attempt-9999')).status).toBe(429);
    });

    it('marks the order failed when the provider cannot create it', async () => {
      const pkg = await w.seedPackage();
      const broken = new SandboxPaymentProvider('test-sandbox-webhook-secret-0123456789abcdef');
      vi.spyOn(broken, 'createOrder').mockRejectedValue(new Error('provider down'));
      w.setProvider(broken);
      w.signIn(customer);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = await createOrder(pkg.id);
      expect(res.status).toBe(502);
      expect(w.finance.snapshot().orders[0]).toMatchObject({ status: 'FAILED', failureReason: 'PROVIDER_ORDER_FAILED' });
    });

    it("hides other customers' orders", async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      const { orderId } = (await createOrder(pkg.id)).body.data;
      w.signIn(w.user());
      expect((await read(api.getOrder(json(), p({ orderId })))).status).toBe(404);
      w.signIn(customer);
      expect((await read(api.getOrder(json(), p({ orderId })))).body.data.status).toBe('PENDING');
    });
  });

  describe('webhooks', () => {
    let orderId: string;
    beforeEach(async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      orderId = (await createOrder(pkg.id)).body.data.orderId;
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('credits coins once, on a verified capture, with a balanced journal', async () => {
      const result = await send(captured(orderId));
      expect(result).toEqual({ status: 200, body: { data: { received: true, outcome: 'PROCESSED' } } });
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
      expect(order(orderId)).toMatchObject({ status: 'SUCCEEDED', providerPaymentId: `pay_${orderId}` });
      const journals = w.finance.journals();
      expect(journals).toHaveLength(1);
      expect(journals[0]!.lines).toEqual([
        { accountCode: 'ASSET:PAYMENT_CLEARING:SANDBOX', debitPaise: BigInt(9900), creditPaise: BigInt(0) },
        { accountCode: 'LIABILITY:CUSTOMER_COINS', debitPaise: BigInt(0), creditPaise: BigInt(9900) },
      ]);
      w.signIn(customer);
      const tx = (await read(api.transactions(json()))).body.data;
      expect(tx.items.map((i: { type: string; coins: number }) => [i.type, i.coins])).toEqual([
        ['BONUS_CREDIT', 10],
        ['PURCHASE', 100],
      ]);
      expect(JSON.stringify(tx)).not.toMatch(/operationKey|actorUserId|lotId/);
    });

    it('ignores duplicate and replayed deliveries of the same event, including concurrent ones', async () => {
      const event = captured(orderId);
      expect((await send(event)).body.data.outcome).toBe('PROCESSED');
      expect((await send(event)).body.data.outcome).toBe('DUPLICATE');
      const parallel = await Promise.all([send(captured(orderId, { eventId: 'evt_same' })), send(captured(orderId, { eventId: 'evt_same' }))]);
      expect(parallel.map((r) => r.body.data.outcome).sort()).toEqual(['DUPLICATE', 'PROCESSED']);
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
      expect(w.finance.journals()).toHaveLength(1);
    });

    it('a second capture event for an already credited order credits nothing', async () => {
      await send(captured(orderId));
      expect((await send(captured(orderId))).body.data.outcome).toBe('PROCESSED');
      const second = await send(captured(orderId, { providerPaymentId: 'pay_other' }));
      expect(second.status).toBe(200);
      expect(w.finance.snapshot().events.at(-1)!.processingError).toBe('SECOND_PAYMENT_FOR_ORDER');
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
    });

    it('rejects bad and stale signatures without storing anything', async () => {
      const forged = new SandboxPaymentProvider('attacker-secret-that-is-long-enough-00000').sign(captured(orderId), w.clock());
      const res = await read(webhook(new Request('https://app.test', { method: 'POST', headers: forged.headers, body: forged.body }), p({ provider: 'sandbox' })));
      expect(res.status).toBe(401);
      expect((await send(captured(orderId), new Date(w.clock().getTime() - 600_000))).status).toBe(401);
      expect(w.finance.snapshot().events).toEqual([]);
      expect(await wallet()).toBeNull();
    });

    it('does not credit an amount or currency mismatch, and records why', async () => {
      expect((await send(captured(orderId, { amountPaise: 100 }))).status).toBe(200);
      expect((await send(captured(orderId, { currency: 'USD' }))).status).toBe(200);
      expect(await wallet()).toBeNull();
      expect(w.finance.snapshot().events.map((e) => e.processingError)).toEqual(['AMOUNT_MISMATCH', 'CURRENCY_MISMATCH']);
      expect(order(orderId).status).toBe('PENDING');
    });

    it('asks the provider to retry an event for an unknown order, storing nothing', async () => {
      const res = await send(captured(orderId, { providerOrderId: 'sbx_order_unknown' }));
      expect(res.status).toBe(503);
      expect(w.finance.snapshot().events).toEqual([]);
    });

    it('handles out-of-order events: failure after success is ignored; a late capture after failure still credits', async () => {
      await send({ kind: 'payment.failed', eventId: 'evt_fail', providerOrderId: order(orderId).providerOrderId, amountPaise: 9900, currency: 'INR', failureCode: 'DECLINED' });
      expect(order(orderId)).toMatchObject({ status: 'FAILED', failureReason: 'DECLINED' });
      await send(captured(orderId));
      expect(order(orderId).status).toBe('SUCCEEDED');
      await send({ kind: 'payment.failed', eventId: 'evt_fail_2', providerOrderId: order(orderId).providerOrderId, amountPaise: 9900, currency: 'INR' });
      expect(order(orderId).status).toBe('SUCCEEDED');
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
    });

    it('is 404 for a provider that is not configured', async () => {
      const res = await read(webhook(w.webhookRequest(captured(orderId)), p({ provider: 'razorpay' })));
      expect(res.status).toBe(404);
    });

    it('keeps the purchase terms when the package changes after the order was created', async () => {
      const pkgId = order(orderId).packageId;
      w.signIn(admin);
      const changed = await read(adminApi.updatePackage(json({ expectedVersion: 1, reason: 'Raising the price for the new quarter.', pricePaise: 19900, coins: 50 }, 'PATCH'), p({ packageId: pkgId })));
      expect(changed.status).toBe(200);
      await send(captured(orderId));
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
      expect(order(orderId).amountPaise).toBe(BigInt(9900));
    });
  });

  describe('refunds', () => {
    const refund = (orderId: string, amountPaise: number, idempotencyKey = 'refund-0001') =>
      read(adminApi.requestRefund(json({ amountPaise, reason: REASON, idempotencyKey }), p({ orderId })));

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('reverses unspent coins at once, completes only on provider confirmation, and journals it', async () => {
      const orderId = await buy((await w.seedPackage()).id);
      w.signIn(admin);
      const { status, body } = await refund(orderId, 9900);
      expect(status).toBe(201);
      expect(body.data).toMatchObject({ status: 'PROCESSING', amountPaise: 9900, purchasedCoinsReversed: 100, bonusCoinsReversed: 10, settledAt: null });
      expect(await wallet()).toEqual({ paid: 0, bonus: 0, held: 0 });
      expect(order(orderId).status).toBe('SUCCEEDED'); // not refunded until the provider confirms

      const processed = { kind: 'refund.processed', eventId: 'evt_refund_1', providerRefundId: body.data.providerRefundId, providerPaymentId: `pay_${orderId}`, amountPaise: 9900, currency: 'INR' };
      expect((await send(processed)).body.data.outcome).toBe('PROCESSED');
      expect((await send(processed)).body.data.outcome).toBe('DUPLICATE');
      expect(order(orderId)).toMatchObject({ status: 'REFUNDED', refundedPaise: BigInt(9900) });
      const refundJournal = w.finance.journals().find((j) => j.sourceType === 'Refund')!;
      expect(refundJournal.lines.map((l) => [l.accountCode, Number(l.debitPaise), Number(l.creditPaise)])).toEqual([
        ['LIABILITY:CUSTOMER_COINS', 9900, 0],
        ['ASSET:PAYMENT_CLEARING:SANDBOX', 0, 9900],
      ]);
      expect(await w.finance.checkIntegrity()).toEqual([]);
    });

    it('is idempotent per key and refuses refunding more than was paid', async () => {
      const orderId = await buy((await w.seedPackage()).id);
      w.signIn(admin);
      const first = await refund(orderId, 4950);
      const again = await refund(orderId, 4950);
      expect(again.body.data.refundId).toBe(first.body.data.refundId);
      expect((await refund(orderId, 5000, 'refund-0002')).body.error).toMatchObject({ code: 'REFUND_NOT_ALLOWED', details: { maxRefundablePaise: 4950 } });
      expect((await refund(orderId, 4950, 'refund-0001')).status).toBe(201);
      expect((await refund(orderId, 1, 'refund-0001')).status).toBe(409);
      expect(w.finance.snapshot().refunds).toHaveLength(1);
    });

    it('only refunds coins that are still unspent, and never held coins', async () => {
      const orderId = await buy((await w.seedPackage()).id);
      await w.finance.transaction(async (tx) => {
        const { debitCoins, reserveCoins } = await import('@/server/wallet/wallet-ledger');
        await debitCoins(tx, { userId: customer.id, operationKey: 'call-1', coins: BigInt(60), type: 'CALL_CHARGE', referenceType: 'Call', referenceId: 'c1' });
        await reserveCoins(tx, { userId: customer.id, holdKey: 'call-2', coins: BigInt(45), expiresAt: new Date(w.clock().getTime() + 60_000) });
      });
      w.signIn(admin);
      // 40 paid coins left of 100 → at most 40% of ₹99 = 3960 paise refundable.
      expect((await refund(orderId, 3961)).body.error.details).toMatchObject({ maxRefundablePaise: 3960, unspentCoins: 40 });
      // 3960 paise needs 40 paid + 4 bonus coins back, but 45 of the 50 left are held for a call.
      expect((await refund(orderId, 3960)).body.error.code).toBe('INSUFFICIENT_COINS');
      expect(w.finance.snapshot().refunds).toEqual([]);
    });

    it('returns the coins to the same lots when the provider reports the refund failed', async () => {
      const orderId = await buy((await w.seedPackage()).id);
      w.signIn(admin);
      const { body } = await refund(orderId, 9900);
      await send({ kind: 'refund.failed', eventId: 'evt_rf', providerRefundId: body.data.providerRefundId, providerPaymentId: `pay_${orderId}`, amountPaise: 9900, currency: 'INR', failureCode: 'BANK_REJECTED' });
      expect(w.finance.snapshot().refunds[0]).toMatchObject({ status: 'FAILED', failureReason: 'BANK_REJECTED' });
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
      expect(order(orderId).status).toBe('SUCCEEDED');
      expect(w.finance.journals().filter((j) => j.sourceType === 'Refund')).toEqual([]);
      expect(await w.finance.checkIntegrity()).toEqual([]);
    });

    it('keeps a refund pending (not failed) when the provider is unreachable, and reconciliation resubmits it', async () => {
      const orderId = await buy((await w.seedPackage()).id);
      const provider = w.sandbox();
      const createRefund = vi.spyOn(provider, 'createRefund').mockRejectedValueOnce(new Error('timeout'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      w.signIn(admin);
      const { body } = await refund(orderId, 9900);
      expect(body.data).toMatchObject({ status: 'REQUESTED', providerRefundId: null, failureReason: 'PROVIDER_UNREACHABLE_RETRYING' });
      expect(await wallet()).toEqual({ paid: 0, bonus: 0, held: 0 });
      w.advance(10 * 60_000);
      const report = await runReconciliation(w.deps);
      expect(report.refundsResubmitted).toBe(1);
      expect(createRefund).toHaveBeenCalledTimes(2);
      expect(createRefund.mock.calls[1]![0].idempotencyKey).toBe(body.data.refundId);
      expect(w.finance.snapshot().refunds[0]!.status).toBe('PROCESSING');
    });

    it('refuses refunds for unpaid orders, and is admin-only', async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      const { orderId } = (await createOrder(pkg.id)).body.data;
      w.signIn(admin);
      expect((await refund(orderId, 100)).body.error.code).toBe('REFUND_NOT_ALLOWED');
      w.signIn(customer);
      expect((await refund(orderId, 100)).status).toBe(403);
    });
  });

  describe('reconciliation', () => {
    it('credits a capture the webhook missed, through the same idempotent path', async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      const { orderId } = (await createOrder(pkg.id)).body.data;
      const provider = w.sandbox();
      vi.spyOn(provider, 'fetchOrder').mockResolvedValue({ status: 'CAPTURED', providerPaymentId: 'pay_rec', amountPaise: BigInt(9900), currency: 'INR' } satisfies ProviderOrderStatus);
      w.advance(10 * 60_000);
      expect((await runReconciliation(w.deps)).ordersCredited).toBe(1);
      expect((await runReconciliation(w.deps)).ordersCredited).toBe(0);
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
      expect(order(orderId)).toMatchObject({ status: 'SUCCEEDED', providerPaymentId: 'pay_rec' });
      expect(w.finance.snapshot().events[0]).toMatchObject({ signatureVerified: false, providerEventId: `reconcile:capture:${orderId}` });
    });

    it('cancels expired unpaid orders, settles processing refunds and releases expired holds', async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      const { orderId } = (await createOrder(pkg.id, 'expiring-0001')).body.data;
      const paid = await buy(pkg.id);
      w.signIn(admin);
      const { body } = await read(adminApi.requestRefund(json({ amountPaise: 1000, reason: REASON, idempotencyKey: 'refund-recon' }), p({ orderId: paid })));
      vi.spyOn(w.sandbox(), 'fetchRefund').mockResolvedValue({ providerRefundId: body.data.providerRefundId, status: 'SUCCEEDED' } satisfies ProviderRefundStatus);
      await w.finance.transaction(async (tx) => {
        const { reserveCoins } = await import('@/server/wallet/wallet-ledger');
        await reserveCoins(tx, { userId: customer.id, holdKey: 'stale-call', coins: BigInt(5), expiresAt: new Date(w.clock().getTime() + 60_000) });
      });
      w.advance(31 * 60_000);
      const report = await runReconciliation(w.deps);
      expect(report).toMatchObject({ ordersCancelled: 1, refundsSettled: 1, holdsReleased: 1, integrityIssues: [] });
      expect(order(orderId)).toMatchObject({ status: 'CANCELLED', failureReason: 'EXPIRED' });
      expect(order(paid)).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedPaise: BigInt(1000) });
      expect((await wallet())!.held).toBe(0);
    });

    it('is admin-only over HTTP and audited', async () => {
      w.signIn(customer);
      expect((await read(adminApi.reconcile(json({})))).status).toBe(403);
      w.signIn(admin);
      expect((await read(adminApi.reconcile(json({})))).status).toBe(200);
      expect(w.audit.entries.map((e) => e.action)).toEqual(['PAYMENT_RECONCILIATION_RUN']);
    });
  });

  describe('admin tools', () => {
    it('creates and edits packages with versions and audit entries; customers cannot', async () => {
      w.signIn(admin);
      const created = await read(adminApi.createPackage(json({ name: 'Value', pricePaise: 19900, coins: 220, bonusCoins: 20, status: 'ACTIVE', reason: 'Launch package for the India store.' })));
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ name: 'Value', pricePaise: 19900, coins: 220, version: 1, status: 'ACTIVE' });
      const id = created.body.data.packageId;
      const off = await read(adminApi.updatePackage(json({ expectedVersion: 1, status: 'INACTIVE', reason: 'Pausing this package for review.' }, 'PATCH'), p({ packageId: id })));
      expect(off.body.data).toMatchObject({ status: 'INACTIVE', version: 2 });
      expect((await read(adminApi.updatePackage(json({ expectedVersion: 1, status: 'ACTIVE', reason: 'Turning the package back on.' }, 'PATCH'), p({ packageId: id })))).status).toBe(409);
      expect((await read(adminApi.createPackage(json({ name: 'Bad', pricePaise: 99.5, coins: 1, reason: 'Testing invalid prices here.' })))).status).toBe(422);
      expect((await read(adminApi.createPackage(json({ name: 'Bad', pricePaise: 9900, coins: 0, reason: 'Testing invalid coin counts.' })))).status).toBe(422);
      expect(w.finance.audit().map((a) => a.action)).toEqual(['COIN_PACKAGE_CREATED', 'COIN_PACKAGE_UPDATED']);
      w.signIn(customer);
      expect((await read(adminApi.createPackage(json({ name: 'X' })))).status).toBe(403);
      expect((await read(adminApi.listPackages(json()))).status).toBe(403);
    });

    it('adjusts wallets only with a reason, through the ledger, idempotently, never below zero', async () => {
      w.signIn(admin);
      const adjust = (body: Record<string, unknown>) => read(adminApi.adjustWallet(json(body), p({ userId: customer.id })));
      expect((await adjust({ direction: 'CREDIT', coins: 50, idempotencyKey: 'goodwill-01' })).status).toBe(422);
      const credited = await adjust({ direction: 'CREDIT', coins: 50, reason: 'Goodwill for a dropped call last week.', idempotencyKey: 'goodwill-01' });
      expect(credited.body.data).toMatchObject({ duplicate: false, availableCoins: 50, bonusCoins: 50, paidCoins: 0 });
      expect((await adjust({ direction: 'CREDIT', coins: 50, reason: 'Goodwill for a dropped call last week.', idempotencyKey: 'goodwill-01' })).body.data.duplicate).toBe(true);
      expect((await adjust({ direction: 'DEBIT', coins: 5, reason: 'Goodwill for a dropped call last week.', idempotencyKey: 'goodwill-01' })).status).toBe(409);
      expect((await adjust({ direction: 'DEBIT', coins: 51, reason: 'Correcting a mistaken goodwill credit.', idempotencyKey: 'correct-01' })).body.error.code).toBe('INSUFFICIENT_COINS');
      expect((await adjust({ direction: 'DEBIT', coins: 20, reason: 'Correcting a mistaken goodwill credit.', idempotencyKey: 'correct-02' })).body.data.availableCoins).toBe(30);
      const ledger = (await read(adminApi.walletLedger(json(), p({ userId: customer.id })))).body.data.items;
      expect(ledger.map((e: { type: string; coins: number; actorUserId: string; reason: string }) => [e.type, e.coins, e.actorUserId, e.reason])).toEqual([
        ['ADMIN_ADJUSTMENT', -20, admin.id, 'Correcting a mistaken goodwill credit.'],
        ['ADMIN_ADJUSTMENT', 50, admin.id, 'Goodwill for a dropped call last week.'],
      ]);
      expect(w.finance.audit().map((a) => a.action)).toEqual(['WALLET_ADJUSTED', 'WALLET_ADJUSTED']);
      expect((await read(adminApi.adjustWallet(json({ direction: 'CREDIT', coins: 5, reason: 'Trying to credit my own wallet.', idempotencyKey: 'self-0001' }), p({ userId: admin.id })))).status).toBe(403);
      w.signIn(customer);
      expect((await read(adminApi.adjustWallet(json({ direction: 'CREDIT', coins: 5, reason: 'Trying to credit my own wallet.', idempotencyKey: 'cust-0001' }), p({ userId: customer.id })))).status).toBe(403);
    });

    it('shows orders, events and journals to admins only', async () => {
      const orderId = await buy((await w.seedPackage()).id);
      w.signIn(admin);
      const detail = (await read(adminApi.getOrder(json(), p({ orderId })))).body.data;
      expect(detail.order).toMatchObject({ status: 'SUCCEEDED', amountPaise: 9900 });
      expect(detail.events).toHaveLength(1);
      expect(detail.journals[0].lines).toHaveLength(2);
      expect((await read(adminApi.listOrders(json(undefined, 'GET', 'https://app.test/x?status=SUCCEEDED')))).body.data.total).toBe(1);
      expect((await read(adminApi.listEvents(json(undefined, 'GET', 'https://app.test/x?errorsOnly=true')))).body.data.total).toBe(0);
      expect((await read(adminApi.getWallet(json(), p({ userId: customer.id })))).body.data).toMatchObject({ availableCoins: 110, lots: [expect.any(Object), expect.any(Object)] });
      w.signIn(customer);
      expect((await read(adminApi.getOrder(json(), p({ orderId })))).status).toBe(403);
      expect((await read(adminApi.listEvents(json()))).status).toBe(403);
    });

    it('simulates sandbox events through the real signature check (sandbox only)', async () => {
      const pkg = await w.seedPackage();
      w.signIn(customer);
      const { orderId } = (await createOrder(pkg.id)).body.data;
      w.signIn(admin);
      const res = await read(adminApi.sandboxEvent(json({ kind: 'payment.captured', targetId: orderId })));
      expect(res.body.data).toMatchObject({ outcome: 'PROCESSED', error: null });
      expect(await wallet()).toEqual({ paid: 100, bonus: 10, held: 0 });
      w.setProvider(null);
      expect((await read(adminApi.sandboxEvent(json({ kind: 'payment.captured', targetId: orderId })))).status).toBe(503);
    });
  });

  it('offers no endpoint that credits coins from the app', () => {
    // simulateCheckout is the development-only test checkout: it never takes coins or amounts from the
    // app and is 404 unless enabled outside production (dummy-payments.test.ts).
    expect(Object.keys(createCustomerPaymentHandlers(w.deps)).sort()).toEqual(['createOrder', 'getOrder', 'packages', 'simulateCheckout', 'transactions', 'wallet']);
  });
});
