import { beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceCall, settleCall } from '@/server/calls/call-engine';
import { createCallHandlers } from '@/server/calls/call-handlers';
import { createCallWorld, type CallWorld } from '@/server/calls/testing/call-fixtures';
import { createAdminEarningsHandlers, createHostEarningsHandlers } from './earnings-handlers';
import { startOfIstDay } from './earnings';
import { InMemoryEarningsStore } from './testing/in-memory-earnings-store';

const read = async (pending: Response | Promise<Response>) => {
  const res = await pending;
  return { status: res.status, body: await res.json() };
};
const post = (body?: unknown) => new Request('https://app.test/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (path: string) => new Request(`https://app.test${path}`);
const p = <K extends string>(params: Record<K, string>) => ({ params: Promise.resolve(params) });

// Seeded pricing: audio 20 coins/min, 100 paise per coin, 30 % commission → per started minute
// gross ₹20.00 (2000 paise), host ₹14.00 (1400), platform ₹6.00 (600).
const GROSS = 2000;
const HOST = 1400;

describe('host earnings', () => {
  let w: CallWorld;
  let earnings: InMemoryEarningsStore;
  let calls: ReturnType<typeof createCallHandlers>;
  let hostApi: ReturnType<typeof createHostEarningsHandlers>;
  let adminApi: ReturnType<typeof createAdminEarningsHandlers>;
  let customer: ReturnType<CallWorld['user']>;

  beforeEach(async () => {
    w = createCallWorld();
    earnings = InMemoryEarningsStore.over(w);
    // Admin handlers also need requireAdmin's dependencies: the world's audit store, and a session
    // resolved from the same signed-in user as `requireClerkUserId` (401 when signed out).
    const deps = {
      ...w.deps,
      earnings,
      audit: w.audit,
      requireSession: async () => ({ userId: await w.deps.requireClerkUserId(), sessionId: 'sess_test' }),
    };
    calls = createCallHandlers(w.deps);
    hostApi = createHostEarningsHandlers(deps);
    adminApi = createAdminEarningsHandlers(deps);
    customer = w.user({ name: 'Customer', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await w.seedPricing();
    await w.fund(customer.id, 1000, 99000);
  });

  async function readyHost(name: string, monetization: 'ACTIVE' | null = 'ACTIVE') {
    const h = w.host({ name, settings: { acceptingCalls: true }, ...(monetization ? { monetization } : {}) });
    await w.online(h.hostId);
    return h;
  }

  /** A connected call of `seconds`, ended by the customer and settled. */
  async function call(host: Awaited<ReturnType<typeof readyHost>>, seconds: number, settle = true) {
    await w.online(host.hostId);
    w.signIn(customer);
    const { body } = await read(calls.request(post({ hostId: host.hostId, callType: 'AUDIO', idempotencyKey: `k-${Math.random().toString(36).slice(2, 12)}` })));
    const callId = body.data.callId as string;
    w.signIn(host.owner);
    await read(calls.accept(post(), p({ callId })));
    await w.lk(callId, host.owner.id, 'participant_joined', w.clock());
    await w.lk(callId, customer.id, 'participant_joined', w.clock());
    w.advance(seconds * 1000);
    if (!settle) {
      // Charge the minutes so far without ending the call.
      await advanceCall(w.deps, callId);
      return callId;
    }
    w.signIn(customer);
    await read(calls.end(post(), p({ callId })));
    await settleCall(w.deps, callId);
    w.advance(60_000);
    return callId;
  }

  describe('GET /api/hosts/me/earnings', () => {
    it('totals the host’s own paid calls in net paise only; free calls earn nothing', async () => {
      const meera = await readyHost('Meera');
      const other = await readyHost('Other');
      await call(meera, 30); // 1 minute
      await call(meera, 61); // 2 minutes
      await call(other, 30);
      const free = await readyHost('Free host', null);
      await call(free, 30);

      w.signIn(meera.owner);
      const { status, body } = await read(hostApi.getMine());
      expect(status).toBe(200);
      expect(body.data).toMatchObject({
        currency: 'INR',
        lifetime: { calls: 2, netPaise: 3 * HOST },
        today: { calls: 2, netPaise: 3 * HOST },
        last7Days: { calls: 2, netPaise: 3 * HOST },
        byStatus: { pending: 3 * HOST, available: 0, processing: 0, paid: 0, reversed: 0 },
        payoutsAvailable: false,
      });
      // Hosts see what they earn, not the platform's split.
      expect(JSON.stringify(body.data)).not.toMatch(/gross|commission/i);

      w.signIn(free.owner);
      expect((await read(hostApi.getMine())).body.data.lifetime).toEqual({ calls: 0, netPaise: 0 });
    });

    it('counts today from midnight in India, and keeps reversed earnings out of the totals', async () => {
      const meera = await readyHost('Meera');
      const first = await call(meera, 30);
      w.advance(2 * 24 * 60 * 60 * 1000);
      await call(meera, 30);
      earnings.setStatus(first, 'REVERSED');

      w.signIn(meera.owner);
      const data = (await read(hostApi.getMine())).body.data;
      expect(data.lifetime).toEqual({ calls: 1, netPaise: HOST });
      expect(data.today).toEqual({ calls: 1, netPaise: HOST });
      expect(data.byStatus).toMatchObject({ pending: HOST, reversed: HOST });

      expect(startOfIstDay(new Date('2026-11-23T18:29:59.000Z')).toISOString()).toBe('2026-11-22T18:30:00.000Z');
      expect(startOfIstDay(new Date('2026-11-23T18:30:00.000Z')).toISOString()).toBe('2026-11-23T18:30:00.000Z');
    });

    it('is only for hosts', async () => {
      w.signIn(customer);
      expect((await read(hostApi.getMine())).body.error.code).toBe('HOST_APPLICATION_REQUIRED');
      w.signIn(null);
      expect((await read(hostApi.getMine())).status).toBe(401);
    });
  });

  describe('admin reports', () => {
    it('are admin-only, before any input is read', async () => {
      const meera = await readyHost('Meera');
      for (const who of [customer, meera.owner]) {
        w.signIn(who);
        expect((await read(adminApi.overview(get('/api/admin/earnings?from=nonsense')))).status).toBe(403);
        expect((await read(adminApi.reconcile(get('/api/admin/earnings/reconcile')))).status).toBe(403);
      }
      w.signIn(null);
      expect((await read(adminApi.hosts(get('/api/admin/earnings/hosts')))).status).toBe(401);
    });

    it('shows gross, commission and net by status, per host, and per earning', async () => {
      const meera = await readyHost('Meera');
      const ravi = await readyHost('Ravi');
      const first = await call(meera, 61); // 2 minutes
      await call(ravi, 30);
      w.signIn(w.admin());

      const overview = (await read(adminApi.overview(get('/api/admin/earnings')))).body.data;
      expect(overview.earned).toEqual({ calls: 2, grossPaise: 3 * GROSS, commissionPaise: 3 * (GROSS - HOST), netPaise: 3 * HOST });
      expect(overview.byStatus.pending).toEqual(overview.earned);
      expect(overview.accounts.hostEarningsPayable).toEqual({ debitPaise: 0, creditPaise: 3 * HOST });
      expect(overview.reconciliation).toEqual({ hostEarningsPayablePaise: 3 * HOST, outstandingEarningsPaise: 3 * HOST, unsettledHostChargesPaise: 0, differencePaise: 0 });

      const hosts = (await read(adminApi.hosts(get('/api/admin/earnings/hosts')))).body.data;
      expect(hosts.items.map((h: { hostName: string; netPaise: number }) => [h.hostName, h.netPaise])).toEqual([
        ['Meera', 2 * HOST],
        ['Ravi', HOST],
      ]);

      const detail = (await read(adminApi.host(get('/api/admin/earnings/hosts/x'), p({ hostId: meera.hostId })))).body.data;
      expect(detail.items).toEqual([expect.objectContaining({ callId: first, status: 'PENDING', grossPaise: 2 * GROSS, commissionPaise: 2 * (GROSS - HOST), netPaise: 2 * HOST })]);

      // A period that ends before the calls has nothing in it.
      const before = (await read(adminApi.overview(get(`/api/admin/earnings?to=${encodeURIComponent('2026-01-01T00:00:00.000Z')}`)))).body.data;
      expect(before.earned.calls).toBe(0);
      expect((await read(adminApi.overview(get('/api/admin/earnings?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z')))).status).toBe(422);
    });

    it('reconciles: clean books are ok, a running call’s charges are accounted for', async () => {
      const meera = await readyHost('Meera');
      await call(meera, 30);
      const ravi = await readyHost('Ravi');
      await call(ravi, 30, false); // still running: charged, not settled
      w.signIn(w.admin());
      const result = (await read(adminApi.reconcile(get('/api/admin/earnings/reconcile')))).body.data;
      expect(result.issues).toEqual([]);
      expect(result.reconciliation).toMatchObject({ unsettledHostChargesPaise: HOST, differencePaise: 0 });
      expect(result.ok).toBe(true);
    });

    it('reports an earning that disagrees with its charges, call and ledger', async () => {
      const meera = await readyHost('Meera');
      const callId = await call(meera, 30);
      earnings.patchEarning(callId, { netAmountPaise: BigInt(HOST + 100) });
      w.signIn(w.admin());
      const result = (await read(adminApi.reconcile(get('/api/admin/earnings/reconcile')))).body.data;
      expect(result.ok).toBe(false);
      expect(result.issues.map((i: { kind: string }) => i.kind).sort()).toEqual(['EARNING_CALL_MISMATCH', 'EARNING_CHARGES_MISMATCH', 'EARNING_SPLIT_INVALID']);
      expect(result.issues[0]).toMatchObject({ callId, hostId: meera.hostId });
      expect(result.reconciliation.differencePaise).toBe(-100);
    });
  });
});
