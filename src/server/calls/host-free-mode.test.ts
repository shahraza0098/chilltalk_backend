import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiscoveryHandlers } from '@/server/discovery/discovery-handlers';
import { createAvailabilityHandlers } from '@/server/presence/availability-handlers';
import { advanceCall, settleCall, sweepCalls } from './call-engine';
import { createCallHandlers } from './call-handlers';
import { createCallWorld, type CallWorld } from './testing/call-fixtures';

/**
 * Host Free Mode ("Accept paid calls" off) and the three call classifications:
 *   A. FREE_QUALIFICATION  host not monetized yet: free, no earnings, counts toward qualification
 *   B. FREE_HOST_MODE      monetized host, paid calls off: free, no earnings, no qualification time
 *   C. PAID                monetized host, paid calls on: billed from the snapshot
 */

const read = async (pending: Response | Promise<Response>) => {
  const res = await pending;
  return { status: res.status, body: await res.json() };
};
const req = (body?: unknown, method = 'POST') =>
  new Request('https://app.test/x', { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const p = (callId: string) => ({ params: Promise.resolve({ callId }) });

describe('host free mode and call classification', () => {
  let w: CallWorld;
  let api: ReturnType<typeof createCallHandlers>;
  let hostApi: ReturnType<typeof createAvailabilityHandlers>;
  let customer: ReturnType<CallWorld['user']>;

  beforeEach(async () => {
    w = createCallWorld();
    api = createCallHandlers(w.deps);
    hostApi = createAvailabilityHandlers({ ...w.deps, callSettings: w.market.callSettings });
    customer = w.user({ name: 'Customer', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    await w.seedPricing(); // 20 coins/min audio, 100 paise/coin, 30 % commission, 60 s interval
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  async function readyHost(options: Parameters<CallWorld['host']>[0] = {}) {
    const h = w.host({ ...options, settings: { acceptingCalls: true, ...options.settings } });
    await w.online(h.hostId);
    return h;
  }
  const request = async (hostId: string, extra: Record<string, unknown> = {}) => {
    w.signIn(customer);
    return read(api.request(req({ hostId, callType: 'AUDIO', idempotencyKey: `call-${Math.random().toString(36).slice(2, 12)}`, ...extra })));
  };
  const preferences = (signedIn: { clerkUserId: string } | null, body?: unknown) => {
    w.signIn(signedIn);
    return read(body === undefined ? hostApi.getPreferences() : hostApi.patchPreferences(req(body, 'PATCH')));
  };
  const wallet = async () => {
    const row = await w.finance.findWallet(customer.id);
    return row === null ? null : { paid: Number(row.purchasedCoins), held: Number(row.heldCoins) };
  };
  const call = (id: string) => w.calls.calls().find((c) => c.id === id)!;

  async function connect(host: Awaited<ReturnType<typeof readyHost>>, callId: string) {
    w.signIn(host.owner);
    expect((await read(api.accept(req(), p(callId)))).status).toBe(200);
    w.advance(1000);
    await w.lk(callId, host.owner.id, 'participant_joined', w.clock());
    await w.lk(callId, customer.id, 'participant_joined', w.clock());
    expect(call(callId).status).toBe('ACTIVE');
  }
  async function endAfter(callId: string, seconds: number) {
    w.advance(seconds * 1000);
    w.signIn(customer);
    return (await read(api.end(req(), p(callId)))).body.data;
  }

  describe('the "Accept paid calls" setting (GET/PATCH /api/hosts/me/call-preferences)', () => {
    it('is on by default for a newly monetized host, and the host can turn it off and on', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      expect((await preferences(h.owner)).body.data).toEqual({ acceptPaidCalls: true, monetizationStatus: 'ACTIVE', canChange: true, newCallBillingMode: 'PAID' });
      expect((await preferences(h.owner, { acceptPaidCalls: false })).body.data).toMatchObject({ acceptPaidCalls: false, newCallBillingMode: 'FREE_HOST_MODE' });
      expect(w.market.settingsOf(h.hostId)).toMatchObject({ acceptPaidCalls: false, acceptingCalls: true });
      expect((await preferences(h.owner, { acceptPaidCalls: true })).body.data).toMatchObject({ acceptPaidCalls: true, newCallBillingMode: 'PAID' });
    });

    it('cannot be changed before monetization is ACTIVE, or while it is suspended', async () => {
      const qualifying = await readyHost();
      expect((await preferences(qualifying.owner)).body.data).toEqual({ acceptPaidCalls: true, monetizationStatus: null, canChange: false, newCallBillingMode: 'FREE_QUALIFICATION' });
      for (const value of [true, false]) {
        const res = await preferences(qualifying.owner, { acceptPaidCalls: value });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('MONETIZATION_NOT_ACTIVE');
      }
      for (const status of ['PENDING_REVIEW', 'REJECTED', 'SUSPENDED'] as const) {
        const h = await readyHost({ monetization: status });
        expect((await preferences(h.owner, { acceptPaidCalls: false })).body.error.code).toBe('MONETIZATION_NOT_ACTIVE');
        expect(w.market.settingsOf(h.hostId)?.acceptPaidCalls).toBe(true);
      }
    });

    it('is refused to a restricted host', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      w.users.patch(h.owner.id, { status: 'SUSPENDED' });
      expect((await preferences(h.owner, { acceptPaidCalls: false })).status).toBe(403);
      expect(w.market.settingsOf(h.hostId)?.acceptPaidCalls).toBe(true);
    });

    it("only the host changes it: customers, signed-out callers and other hosts' ids get nowhere", async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      expect((await preferences(customer, { acceptPaidCalls: false })).status).toBe(403);
      expect((await preferences(null, { acceptPaidCalls: false })).status).toBe(401);
      // There is no host id to aim at: the body is strict.
      expect((await preferences(h.owner, { acceptPaidCalls: false, hostId: 'someone-else' })).status).toBe(422);
      expect((await preferences(h.owner, { acceptPaidCalls: 'no' })).status).toBe(422);
      expect(w.market.settingsOf(h.hostId)?.acceptPaidCalls).toBe(true);
    });

    it('does not touch availability settings, and availability updates do not touch it', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await preferences(h.owner, { acceptPaidCalls: false });
      w.signIn(h.owner);
      await read(hostApi.patchMine(req({ videoEnabled: false }, 'PATCH')));
      expect(w.market.settingsOf(h.hostId)).toEqual({ acceptingCalls: true, audioEnabled: true, videoEnabled: false, acceptPaidCalls: false });
    });
  });

  describe('the three classifications', () => {
    it('A. qualification call: free, no earnings, verified time counts toward qualification', async () => {
      const h = await readyHost();
      w.market.seedQualification(h.hostId, { completedSeconds: 100, status: 'QUALIFYING' });
      const { body } = await request(h.hostId);
      expect(body.data).toMatchObject({ billingMode: 'FREE_QUALIFICATION', free: true, ratePerMinuteCoins: 0 });
      await connect(h, body.data.callId);
      expect(await endAfter(body.data.callId, 50)).toMatchObject({ chargedCoins: 0, connectedSeconds: 50, settled: true });
      expect(w.market.qualificationOf(h.hostId)).toMatchObject({ completedSeconds: 150 });
      expect(w.calls.earnings()).toEqual([]);
    });

    it('B. monetized host in Free Mode: free, no earnings, and no qualification time', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      w.market.seedQualification(h.hostId, { completedSeconds: 3600, status: 'QUALIFICATION_COMPLETED' });
      await preferences(h.owner, { acceptPaidCalls: false });
      const { status, body } = await request(h.hostId);
      expect(status).toBe(201);
      expect(body.data).toMatchObject({ billingMode: 'FREE_HOST_MODE', free: true, ratePerMinuteCoins: 0 });
      expect(await wallet()).toBeNull(); // no balance needed, nothing held
      expect(w.notices.find((n) => n.event === 'call:incoming')?.payload).toMatchObject({ billingMode: 'FREE_HOST_MODE', free: true, earningsPaise: 0 });
      await connect(h, body.data.callId);
      w.advance(90_000);
      await advanceCall(w.deps, body.data.callId); // billing ticks must not charge a free call
      const ended = await endAfter(body.data.callId, 35);
      expect(ended).toMatchObject({ billingMode: 'FREE_HOST_MODE', chargedCoins: 0, connectedSeconds: 125, billedMinutes: 0, settled: true });
      expect(call(body.data.callId)).toMatchObject({ settlementError: null, totalChargedCoins: BigInt(0), hostEarningsPaise: BigInt(0) });
      expect(w.calls.charges()).toEqual([]);
      expect(w.calls.earnings()).toEqual([]);
      expect(w.finance.journals()).toEqual([]);
      expect(w.market.qualificationOf(h.hostId)).toMatchObject({ completedSeconds: 3600 });
      expect(w.market.entries()).toEqual([]);
      expect(await settleCall(w.deps, body.data.callId)).toBe('ALREADY_SETTLED');
      // The host's view says no earnings.
      w.signIn(h.owner);
      expect((await read(api.get(req(undefined, 'GET'), p(body.data.callId)))).body.data).toMatchObject({ billingMode: 'FREE_HOST_MODE', earningsPaise: 0 });
    });

    it('B. a Free Mode host stays discoverable and callable; the preflight shows FREE and needs no balance', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await preferences(h.owner, { acceptPaidCalls: false });
      const discovery = createDiscoveryHandlers(w.deps);
      w.signIn(customer);
      const res = await read(discovery.callEligibility(new Request('https://app.test/x?callType=AUDIO'), { params: Promise.resolve({ hostId: h.hostId }) }));
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ eligible: true, billingMode: 'FREE_HOST_MODE', free: true, ratePerMinuteCoins: 0, requiresBalanceCheck: false });
    });

    it('C. monetized host accepting paid calls: billed from the snapshot, host share and commission recorded once', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const { body } = await request(h.hostId);
      expect(body.data).toMatchObject({ billingMode: 'PAID', free: false, ratePerMinuteCoins: 20 });
      await connect(h, body.data.callId);
      const ended = await endAfter(body.data.callId, 61);
      expect(ended).toMatchObject({ billingMode: 'PAID', billedMinutes: 2, chargedCoins: 40 });
      expect(w.calls.earnings()).toEqual([{ hostId: h.hostId, callId: body.data.callId, grossAmountPaise: BigInt(4000), commissionPaise: BigInt(1200), netAmountPaise: BigInt(2800) }]);
      expect(await wallet()).toEqual({ paid: 60, held: 0 });
      expect(await w.finance.checkIntegrity()).toEqual([]);
    });

    it('records the preference and the decision on the REQUESTED event', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await preferences(h.owner, { acceptPaidCalls: false });
      const { body } = await request(h.hostId);
      expect(w.calls.callEvents().find((e) => e.callId === body.data.callId && e.kind === 'REQUESTED')?.metadata).toEqual({
        callType: 'AUDIO',
        billingMode: 'FREE_HOST_MODE',
        hostAcceptPaidCalls: false,
        monetizationStatus: 'ACTIVE',
        ratePerMinuteCoins: 0,
        pricingVersionId: null,
      });
    });
  });

  describe('the billing mode is fixed when the call is created', () => {
    it('a paid call keeps billing after the host turns paid calls off mid-call', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const { body } = await request(h.hostId);
      await connect(h, body.data.callId);
      expect((await preferences(h.owner, { acceptPaidCalls: false })).status).toBe(200);
      const ended = await endAfter(body.data.callId, 125);
      expect(ended).toMatchObject({ billingMode: 'PAID', billedMinutes: 3, chargedCoins: 60 });
      expect(w.calls.earnings()).toHaveLength(1);
    });

    it('a Free Mode call stays free after the host turns paid calls on mid-call', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await preferences(h.owner, { acceptPaidCalls: false });
      await w.fund(customer.id, 100, 9900);
      const { body } = await request(h.hostId);
      await connect(h, body.data.callId);
      expect((await preferences(h.owner, { acceptPaidCalls: true })).status).toBe(200);
      w.advance(70_000);
      await advanceCall(w.deps, body.data.callId);
      const ended = await endAfter(body.data.callId, 30);
      expect(ended).toMatchObject({ billingMode: 'FREE_HOST_MODE', chargedCoins: 0, connectedSeconds: 100 });
      expect(await wallet()).toEqual({ paid: 100, held: 0 });
      // The next call is paid.
      await w.online(h.hostId);
      expect((await request(h.hostId)).body.data).toMatchObject({ billingMode: 'PAID' });
    });

    it('uses the setting committed when the call row is written, not the one the preflight saw', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      // The host turns paid calls off after eligibility was checked but before the call is written.
      const findCurrent = w.deps.pricing.findCurrent.bind(w.deps.pricing);
      vi.spyOn(w.deps.pricing, 'findCurrent').mockImplementationOnce(async (at) => {
        w.market.setSettings(h.hostId, { acceptPaidCalls: false });
        return findCurrent(at);
      });
      const { body } = await request(h.hostId);
      expect(body.data).toMatchObject({ billingMode: 'FREE_HOST_MODE', ratePerMinuteCoins: 0 });
      expect(await wallet()).toEqual({ paid: 100, held: 0 });
    });

    it('refuses with BILLING_MODE_CHANGED when the mode differs from what the customer was shown', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      // Shown FREE, but the host is charging: never charge a customer who expected a free call.
      const shownFree = await request(h.hostId, { expectedBillingMode: 'FREE_HOST_MODE' });
      expect(shownFree.status).toBe(409);
      expect(shownFree.body.error).toMatchObject({ code: 'BILLING_MODE_CHANGED', details: { billingMode: 'PAID', ratePerMinuteCoins: 20 } });
      expect(w.calls.calls()).toEqual([]);
      expect(await wallet()).toEqual({ paid: 100, held: 0 });
      await preferences(h.owner, { acceptPaidCalls: false });
      const shownPaid = await request(h.hostId, { expectedBillingMode: 'PAID' });
      expect(shownPaid.body.error).toMatchObject({ code: 'BILLING_MODE_CHANGED', details: { billingMode: 'FREE_HOST_MODE', ratePerMinuteCoins: 0 } });
      expect((await request(h.hostId, { expectedBillingMode: 'FREE_HOST_MODE' })).status).toBe(201);
    });

    it('refuses a call when an admin decision lands between the preflight and the write', async () => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const findCurrent = w.deps.pricing.findCurrent.bind(w.deps.pricing);
      vi.spyOn(w.deps.pricing, 'findCurrent').mockImplementationOnce(async (at) => {
        w.market.seedMonetization(h.hostId, { status: 'SUSPENDED' });
        return findCurrent(at);
      });
      const res = await request(h.hostId);
      expect(res.status).toBe(409);
      expect(res.body.error.details.reasons).toEqual(['HOST_STATUS_CHANGED']);
      expect(w.calls.calls()).toEqual([]);
    });
  });

  describe('paid billing by connected time (sandbox coins)', () => {
    it.each([
      [20, 1],
      [60, 1],
      [61, 2],
      [125, 3],
      [180, 3],
      [181, 4],
    ])('%i s connected → %i billed minutes, charged and earned once, journals balanced', async (seconds, minutes) => {
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 200, 19800);
      const { body } = await request(h.hostId);
      await connect(h, body.data.callId);
      const ended = await endAfter(body.data.callId, seconds);
      const coins = minutes * 20;
      expect(ended).toMatchObject({ connectedSeconds: seconds, billedMinutes: minutes, chargedCoins: coins, settled: true });
      expect(await wallet()).toEqual({ paid: 200 - coins, held: 0 });
      const gross = coins * 100;
      expect(w.calls.earnings()).toEqual([
        { hostId: h.hostId, callId: body.data.callId, grossAmountPaise: BigInt(gross), commissionPaise: BigInt(gross * 0.3), netAmountPaise: BigInt(gross * 0.7) },
      ]);
      expect(w.calls.charges().map((c) => c.intervalNumber)).toEqual(Array.from({ length: minutes }, (_, i) => i + 1));
      // Settling again, sweeping and the queued settle job change nothing.
      expect(await settleCall(w.deps, body.data.callId)).toBe('ALREADY_SETTLED');
      await sweepCalls(w.deps);
      expect(w.calls.earnings()).toHaveLength(1);
      for (const journal of w.finance.journals()) {
        const debit = journal.lines.reduce((s, l) => s + l.debitPaise, BigInt(0));
        const credit = journal.lines.reduce((s, l) => s + l.creditPaise, BigInt(0));
        expect(debit).toBe(credit);
      }
      expect(await w.finance.checkIntegrity()).toEqual([]);
    });
  });
});
