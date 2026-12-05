import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/prisma/db';
import { ApiError } from '@/lib/api/response';
import { prismaDiscoveryStore } from '@/server/discovery/discovery-store';
import { prismaFinanceStore } from '@/server/finance/finance-store';
import { prismaHostStore } from '@/server/hosts/host-store';
import { simulateMyCheckout } from '@/server/payments/dummy-payments';
import { createPaymentOrder, type PaymentsDeps } from '@/server/payments/payment-orders';
import { SandboxPaymentProvider } from '@/server/payments/payment-provider';
import { updateMyCallPreferences } from '@/server/presence/call-preferences';
import { prismaCallSettingsStore } from '@/server/presence/call-settings-store';
import { postgresPresenceService } from '@/server/presence/presence-service';
import type { PricingVersion } from '@/server/pricing/pricing-rules';
import type { PricingStore } from '@/server/pricing/pricing-store';
import { prismaPricingStore } from '@/server/pricing/pricing-store';
import { prismaQualificationStore } from '@/server/qualification/qualification-store';
import type { UserProfileDeps } from '@/server/users/user-profile';
import { prismaUserStore } from '@/server/users/user-store';
import { chargeInterval } from './call-billing';
import { advanceCall, handleMediaEvent, settleCall, sweepCalls, terminate, type EngineDeps } from './call-engine';
import { roomNameFor } from './call-rules';
import type { CallJobs, CallNotifier } from './call-signals';
import { prismaCallStore, type CallStore } from './call-store';
import { acceptCall, cancelCall, endCall, requestCall, type CallDeps } from './calls';
import type { MediaService } from './media';

/**
 * Step 15.1 integration tests on the real PostgreSQL dev database (Supabase), with committed
 * transactions through the production stores: row locks, unique indexes, CHECK constraints and
 * the append-only / balanced-journal triggers are the database's own.
 *
 * What is not real here: LiveKit (participant events are fed to the same webhook handler a
 * verified LiveKit webhook reaches), the clock (a virtual clock passed as `now`), Clerk (callers
 * are identified by their stored Clerk ids) and the global pricing version: the dev database has
 * none, and creating one would change pricing for every dev user, so `findCurrent` returns a fixed
 * in-test version (20 coins/min audio, 100 paise per coin, 30 % commission) that calls snapshot
 * with pricingVersionId null. Coins come from the sandbox test checkout (signed sandbox events).
 *
 * Rows are tagged (`ztest151-…` Clerk ids and names) and stay: coin ledger rows and journals are
 * append-only by design. At the end the test hosts are hidden and stop accepting calls, the test
 * packages are made INACTIVE and no call is left open.
 *
 * Run: pnpm test:live src/server/calls/calls-postgres.live.test.ts
 */

const TAG = `ztest151${Date.now().toString(36)}`;
const ZERO = BigInt(0);

let clock = new Date();
const now = () => clock;
const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};

const TEST_PRICING: PricingVersion = {
  id: null as unknown as string, // not a row in PricingVersion (see the header comment)
  version: 0,
  audioCoinsPerMinute: 20,
  videoCoinsPerMinute: 30,
  coinValuePaise: 100,
  platformCommissionBps: 3000,
  billingIntervalSeconds: 60,
  effectiveFrom: new Date(0),
  createdBy: 'test',
  reason: 'Step 15.1 integration test pricing',
  createdAt: new Date(0),
};
const pricing: PricingStore = { ...prismaPricingStore, findCurrent: async () => TEST_PRICING };
const media: MediaService = {
  configured: true,
  url: 'wss://livekit.test',
  ensureRoom: async () => {},
  deleteRoom: async () => {},
  createToken: async () => 'token',
  verifyWebhook: async () => null,
};
const notices: { userId: string; event: string; payload: Record<string, unknown> }[] = [];
const notifier: CallNotifier = { toUser: (userId, event, payload) => notices.push({ userId, event, payload }) };
const jobs: CallJobs = { checkAt: async () => {}, settle: async () => {} };
const clerk = { getUser: async () => null, updateName: async () => { throw new Error('unused'); } } as unknown as UserProfileDeps['clerk'];

function makeDeps(calls: CallStore = prismaCallStore): CallDeps & { callSettings: typeof prismaCallSettingsStore } {
  return {
    store: prismaUserStore,
    clerk,
    hosts: prismaHostStore,
    discovery: prismaDiscoveryStore,
    presence: postgresPresenceService,
    pricing,
    qualification: prismaQualificationStore,
    imageStorage: undefined as never,
    calls,
    media,
    notifier,
    jobs,
    callSettings: prismaCallSettingsStore,
    now,
  };
}
const deps = makeDeps();
const provider = new SandboxPaymentProvider(randomBytes(32).toString('hex'));
const payments: PaymentsDeps = { store: prismaUserStore, clerk, finance: prismaFinanceStore, provider: () => provider, sandboxTools: { simulatorAllowed: true, dummyCheckout: true }, now };

const { User, HostProfile, HostKycApplication, HostAvailability, HostMonetization, HostQualification, HostQualificationEntry, CallSession, CallEvent, CallCharge, HostEarning, CoinHold, CoinPackage } =
  db.orm.public;

type Person = { id: string; clerkUserId: string };
const hostIds: string[] = [];
const packageIds: string[] = [];
let seq = 0;

async function person(label: string): Promise<Person> {
  return User.select('id', 'clerkUserId').create({ clerkUserId: `user_${TAG}_${label}`, name: `${TAG} ${label}`, status: 'ACTIVE', createdAt: new Date('2026-01-01T00:00:00Z') });
}

async function makeHost(label: string, monetized: boolean) {
  const owner = await person(label);
  const host = await HostProfile.select('id').create({
    userId: owner.id,
    bio: 'Integration test host for Step 15.1 paid-call verification.',
    languages: ['en'],
    profileImage: `${TAG}/${label}.jpg`,
    verificationStatus: 'APPROVED',
    isApproved: true,
    applicationReviewedAt: new Date(),
    applicationVersion: 1,
  });
  hostIds.push(host.id);
  await HostKycApplication.create({ hostId: host.id, status: 'APPROVED' });
  await HostAvailability.create({ hostId: host.id, acceptingCalls: true });
  if (monetized) {
    await HostQualification.create({ hostId: host.id, completedSeconds: 3600, status: 'QUALIFICATION_COMPLETED', completedAt: new Date() });
    await HostMonetization.create({ hostId: host.id, status: 'ACTIVE', activatedAt: new Date(), decidedAt: new Date() });
  }
  return { owner, hostId: host.id };
}

async function makePackage(coins: number) {
  const pkg = await CoinPackage.select('id').create({
    name: `${TAG} test ${coins} coins`,
    pricePaise: BigInt(coins * 99),
    baseCoins: BigInt(coins),
    bonusCoins: ZERO,
    currency: 'INR',
    status: 'ACTIVE',
    // On sale only while this test runs; made INACTIVE at the end as well.
    effectiveFrom: new Date(Date.now() - 60_000),
    effectiveUntil: new Date(Date.now() + 30 * 60_000),
  });
  packageIds.push(pkg.id);
  return pkg.id;
}

/** Buys a package through the sandbox test checkout (signed, verified sandbox event). */
async function buy(customer: Person, packageId: string, outcome: 'SUCCESS' | 'DUPLICATE_WEBHOOK' = 'SUCCESS') {
  const order = await createPaymentOrder(payments, customer.clerkUserId, { packageId, idempotencyKey: `${TAG}-${seq++}` });
  return simulateMyCheckout(payments, customer.clerkUserId, order.orderId, { outcome });
}

async function wallet(userId: string) {
  const w = await prismaFinanceStore.findWallet(userId);
  return w === null ? null : { paid: Number(w.purchasedCoins), bonus: Number(w.bonusCoins), held: Number(w.heldCoins) };
}

async function online(hostId: string) {
  await postgresPresenceService.heartbeat(hostId, clock);
}

async function lk(callId: string, identity: string, type: 'participant_joined' | 'participant_left', occurredAt = clock, id = `${TAG}_ev${seq++}`) {
  return handleMediaEvent(deps, { id, event: type, roomName: roomNameFor(callId), participantIdentity: identity, occurredAt });
}

async function request(customer: Person, hostId: string, extra: { expectedBillingMode?: 'PAID' | 'FREE_HOST_MODE' | 'FREE_QUALIFICATION' } = {}) {
  await online(hostId);
  return requestCall(deps, customer.clerkUserId, { hostId, callType: 'AUDIO', idempotencyKey: `${TAG}-${seq++}`, ...extra });
}

/** Requests, accepts and connects a call; both participants join one second after acceptance. */
async function connected(customer: Person, host: { owner: Person; hostId: string }) {
  const call = await request(customer, host.hostId);
  await acceptCall(deps, host.owner.clerkUserId, call.callId);
  advance(1);
  await lk(call.callId, host.owner.id, 'participant_joined');
  await lk(call.callId, customer.id, 'participant_joined');
  const row = await prismaCallStore.findCall(call.callId);
  expect(row?.status).toBe('ACTIVE');
  return call.callId;
}

async function journalsBalanced(sourceType: string, ids: string[]) {
  const journals = await prismaFinanceStore.listJournals(sourceType, ids);
  return {
    count: journals.length,
    balanced: journals.every((j) => j.lines.reduce((s, l) => s + l.debitPaise, ZERO) === j.lines.reduce((s, l) => s + l.creditPaise, ZERO)),
  };
}

async function openHolds(callId: string) {
  return CoinHold.select('holdKey').where((h) => h.referenceId.eq(callId)).all().then((rows) => rows.length);
}

let paidHost: Awaited<ReturnType<typeof makeHost>>;
let freeHost: Awaited<ReturnType<typeof makeHost>>;
let qualifyingHost: Awaited<ReturnType<typeof makeHost>>;
let pkg200: string;
let pkg40: string;
const customers: Person[] = [];

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  paidHost = await makeHost('paidhost', true);
  freeHost = await makeHost('freehost', true);
  qualifyingHost = await makeHost('qualhost', false);
  for (let i = 0; i < 4; i++) customers.push(await person(`c${i}`));
  pkg200 = await makePackage(200);
  pkg40 = await makePackage(40);
}, 120_000);

afterAll(async () => {
  try {
    // Nothing left open, test hosts out of discovery and off calls, test packages off sale.
    const open = await CallSession.select('id').where((c) => c.hostId.in(hostIds)).all();
    for (const { id } of open) {
      await prismaCallStore.transaction(async (tx) => {
        const locked = await tx.lockCall(id);
        if (locked !== null && ['REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE'].includes(locked.status)) await terminate(tx, locked, 'FAILED', 'TEST_CLEANUP', null, clock);
      });
      await settleCall(deps, id).catch(() => undefined);
    }
    for (const hostId of hostIds) await postgresPresenceService.goOffline(hostId);
    if (hostIds.length > 0) {
      await HostAvailability.where((a) => a.hostId.in(hostIds)).updateAndCount({ acceptingCalls: false });
      await HostProfile.where((h) => h.id.in(hostIds)).updateAndCount({ discoveryHiddenAt: new Date(), discoveryHiddenReason: 'Step 15.1 integration test host' });
    }
    if (packageIds.length > 0) await CoinPackage.where((p) => p.id.in(packageIds)).updateAndCount({ status: 'INACTIVE' });
  } finally {
    await db.close();
  }
}, 180_000);

describe('Step 15.1 on PostgreSQL (committed transactions)', () => {
  it('funds customers through the sandbox test checkout: duplicate webhooks credit once, journals balance', async () => {
    const [c0, c1, c2, c3] = customers as [Person, Person, Person, Person];
    const dup = await buy(c0, pkg200, 'DUPLICATE_WEBHOOK');
    expect(dup).toMatchObject({ webhooks: ['PROCESSED', 'DUPLICATE'], order: { status: 'SUCCEEDED', credited: true, sandbox: true } });
    await buy(c0, pkg200);
    expect(await wallet(c0.id)).toEqual({ paid: 400, bonus: 0, held: 0 });
    await buy(c1, pkg200);
    await buy(c2, pkg40);
    await buy(c3, pkg200);
    const orders = await db.orm.public.PaymentOrder.select('id', 'provider').where((o) => o.userId.in(customers.map((c) => c.id))).all();
    expect(orders.every((o) => o.provider === 'sandbox')).toBe(true);
    const journals = await prismaFinanceStore.listJournals('PaymentOrder', orders.map((o) => o.id));
    expect(journals.map((j) => j.lines.map((l) => l.accountCode).sort().join())).toEqual(Array(5).fill('ASSET:PAYMENT_CLEARING:SANDBOX,LIABILITY:CUSTOMER_COINS'));
    expect((await journalsBalanced('PaymentOrder', orders.map((o) => o.id))).balanced).toBe(true);
  }, 240_000);

  it('other test-checkout outcomes: failed, cancelled and delayed credit nothing', async () => {
    const buyer = await person('buyer');
    for (const outcome of ['FAILED', 'CANCELLED', 'DELAYED'] as const) {
      const order = await createPaymentOrder(payments, buyer.clerkUserId, { packageId: pkg40, idempotencyKey: `${TAG}-${seq++}` });
      const result = await simulateMyCheckout(payments, buyer.clerkUserId, order.orderId, { outcome });
      expect(result.order.status).toBe(outcome === 'FAILED' ? 'FAILED' : outcome === 'CANCELLED' ? 'CANCELLED' : 'PENDING');
    }
    expect(await wallet(buyer.id)).toBeNull();
  }, 120_000);

  it('A. qualification call: free, no earnings, verified time counts toward qualification', async () => {
    const c = customers[1]!;
    const callId = await connected(c, qualifyingHost);
    advance(50);
    const ended = await endCall(deps, c.clerkUserId, callId);
    expect(ended).toMatchObject({ billingMode: 'FREE_QUALIFICATION', chargedCoins: 0, connectedSeconds: 50, settled: true });
    expect(await HostQualificationEntry.select('eligibleSeconds').where({ callId }).first()).toMatchObject({ eligibleSeconds: 50 });
    expect(await HostQualification.select('completedSeconds').where({ hostId: qualifyingHost.hostId }).first()).toMatchObject({ completedSeconds: 50 });
    expect(await CallCharge.select('callId').where({ callId }).all()).toEqual([]);
    expect(await HostEarning.select('id').where({ callId }).first()).toBeNull();
  }, 120_000);

  it('B. monetized host in Free Mode: free, no earnings, no qualification time; stays free when the host turns paid calls on mid-call', async () => {
    const c = customers[1]!;
    expect(await updateMyCallPreferences(deps, freeHost.owner.clerkUserId, { acceptPaidCalls: false })).toMatchObject({ acceptPaidCalls: false, newCallBillingMode: 'FREE_HOST_MODE' });
    const before = await wallet(c.id);
    const callId = await connected(c, freeHost);
    expect((await prismaCallStore.findCall(callId))?.billingMode).toBe('FREE_HOST_MODE');
    await updateMyCallPreferences(deps, freeHost.owner.clerkUserId, { acceptPaidCalls: true });
    advance(70);
    await advanceCall(deps, callId);
    advance(30);
    const ended = await endCall(deps, c.clerkUserId, callId);
    expect(ended).toMatchObject({ billingMode: 'FREE_HOST_MODE', chargedCoins: 0, connectedSeconds: 100, billedMinutes: 0, settled: true });
    expect(await wallet(c.id)).toEqual(before);
    expect(await CallCharge.select('callId').where({ callId }).all()).toEqual([]);
    expect(await HostEarning.select('id').where({ callId }).first()).toBeNull();
    expect(await HostQualificationEntry.select('id').where({ callId }).first()).toBeNull();
    expect(await HostQualification.select('completedSeconds').where({ hostId: freeHost.hostId }).first()).toMatchObject({ completedSeconds: 3600 });
    const requested = await CallEvent.select('metadata').where({ callId, eventType: 'REQUESTED' }).first();
    expect(requested?.metadata).toMatchObject({ billingMode: 'FREE_HOST_MODE', hostAcceptPaidCalls: false, monetizationStatus: 'ACTIVE' });
    // The next call with the host is paid.
    const next = await request(c, freeHost.hostId);
    expect(next.billingMode).toBe('PAID');
    await cancelCall(deps, c.clerkUserId, next.callId);
    expect(await openHolds(next.callId)).toBe(1); // one released hold row, not held
    expect(await wallet(c.id)).toEqual(before);
  }, 180_000);

  it.each([
    [20, 1],
    [60, 1],
    [61, 2],
    [125, 3],
    [180, 3],
    [181, 4],
  ])('C. paid call, %i s connected → %i billed minutes, charged and earned once, holds released, journals balanced', async (seconds, minutes) => {
    const c = customers[0]!;
    const before = (await wallet(c.id))!;
    const callId = await connected(c, paidHost);
    // Billing ticks as the worker would run them, every 30 s.
    for (let t = 30; t < seconds; t += 30) {
      advance(30);
      await advanceCall(deps, callId);
    }
    advance(seconds - Math.floor((seconds - 1) / 30) * 30);
    if (seconds === 125) {
      // The host turns paid calls off mid-call: this call keeps its paid snapshot.
      await updateMyCallPreferences(deps, paidHost.owner.clerkUserId, { acceptPaidCalls: false });
    }
    const ended = await endCall(deps, c.clerkUserId, callId);
    if (seconds === 125) await updateMyCallPreferences(deps, paidHost.owner.clerkUserId, { acceptPaidCalls: true });
    const coins = minutes * 20;
    expect(ended).toMatchObject({ billingMode: 'PAID', connectedSeconds: seconds, billedMinutes: minutes, chargedCoins: coins, settled: true });
    expect(await wallet(c.id)).toEqual({ paid: before.paid - coins, bonus: 0, held: 0 });
    const charges = await CallCharge.select('intervalNumber', 'coinsCharged', 'hostAmountPaise', 'platformAmountPaise').where({ callId }).all();
    expect(charges.map((ch) => ch.intervalNumber).sort((a, b) => a - b)).toEqual(Array.from({ length: minutes }, (_, i) => i + 1));
    const earnings = await HostEarning.select('grossAmountPaise', 'commissionPaise', 'netAmountPaise').where({ callId }).all();
    const gross = coins * 100;
    expect(earnings).toEqual([{ grossAmountPaise: BigInt(gross), commissionPaise: BigInt(gross * 0.3), netAmountPaise: BigInt(gross * 0.7) }]);
    expect(await journalsBalanced('CallSession', [callId])).toEqual({ count: minutes, balanced: true });
    expect(await CoinHold.select('status').where((h) => h.referenceId.eq(callId)).all().then((rows) => rows.filter((r) => r.status === 'HELD').length)).toBe(0);
    // Settling again (sequentially and concurrently) changes nothing.
    const again = await Promise.all([settleCall(deps, callId), settleCall(deps, callId), settleCall(deps, callId)]);
    expect(again).toEqual(['ALREADY_SETTLED', 'ALREADY_SETTLED', 'ALREADY_SETTLED']);
    expect(await HostEarning.select('id').where({ callId }).all()).toHaveLength(1);
  }, 240_000);

  it('two customers calling the same host at the same instant: one call, the loser holds nothing', async () => {
    const [, c1, , c3] = customers as [Person, Person, Person, Person];
    await online(paidHost.hostId);
    const before = { c1: await wallet(c1.id), c3: await wallet(c3.id) };
    const results = await Promise.allSettled([c1, c3].map((c) => requestCall(deps, c.clerkUserId, { hostId: paidHost.hostId, callType: 'AUDIO', idempotencyKey: `${TAG}-${seq++}` })));
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0]!.reason as ApiError).code).toBe('CALL_NOT_ALLOWED');
    const open = (await CallSession.select('id', 'customerId', 'status').where({ hostId: paidHost.hostId }).all()).filter((r) => ['REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE'].includes(r.status));
    expect(open).toHaveLength(1);
    const winner = open[0]!.customerId === c1.id ? c1 : c3;
    const loser = winner === c1 ? c3 : c1;
    expect(await wallet(winner.id)).toMatchObject({ held: 20 });
    expect(await wallet(loser.id)).toEqual(loser === c1 ? before.c1 : before.c3);
    await cancelCall(deps, winner.clerkUserId, open[0]!.id);
    expect(await wallet(winner.id)).toMatchObject({ held: 0 });
  }, 120_000);

  it('a preference change waits for a call being created (share lock), so the call never uses a stale value', async () => {
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const creating = prismaCallStore.transaction(async (tx) => {
      const preference = await tx.readBillingPreference(paidHost.hostId);
      locked();
      await held;
      return preference;
    });
    await lockTaken;
    let changed = false;
    const change = updateMyCallPreferences(deps, paidHost.owner.clerkUserId, { acceptPaidCalls: false }).then((v) => {
      changed = true;
      return v;
    });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(changed).toBe(false); // blocked behind the call-creating transaction
    release();
    expect(await creating).toEqual({ acceptPaidCalls: true, monetizationStatus: 'ACTIVE' });
    expect(await change).toMatchObject({ acceptPaidCalls: false });
    await updateMyCallPreferences(deps, paidHost.owner.clerkUserId, { acceptPaidCalls: true });
  }, 120_000);

  it('toggling Free Mode while calls are being requested: every call matches the setting it recorded, holds only on paid calls', async () => {
    const c = customers[3]!;
    for (let i = 0; i < 6; i++) {
      await online(paidHost.hostId);
      const target = i % 2 === 0;
      const [call] = await Promise.all([
        requestCall(deps, c.clerkUserId, { hostId: paidHost.hostId, callType: 'AUDIO', idempotencyKey: `${TAG}-${seq++}` }),
        updateMyCallPreferences(deps, paidHost.owner.clerkUserId, { acceptPaidCalls: !target }),
      ]);
      const event = await CallEvent.select('metadata').where({ callId: call.callId, eventType: 'REQUESTED' }).first();
      const recorded = (event!.metadata as { hostAcceptPaidCalls: boolean }).hostAcceptPaidCalls;
      expect(call.billingMode).toBe(recorded ? 'PAID' : 'FREE_HOST_MODE');
      expect((await wallet(c.id))!.held).toBe(recorded ? 20 : 0);
      await cancelCall(deps, c.clerkUserId, call.callId);
    }
    await updateMyCallPreferences(deps, paidHost.owner.clerkUserId, { acceptPaidCalls: true });
    expect((await wallet(c.id))!.held).toBe(0);
  }, 240_000);

  it('insufficient balance: the call ends at the last affordable minute, the wallet never goes negative', async () => {
    const c = customers[2]!; // 40 coins: two minutes
    const callId = await connected(c, paidHost);
    for (let t = 0; t < 200; t += 30) {
      advance(30);
      if ((await advanceCall(deps, callId)).ended) break;
    }
    const row = (await prismaCallStore.findCall(callId))!;
    expect(row).toMatchObject({ status: 'COMPLETED', endReason: 'INSUFFICIENT_BALANCE', billedIntervals: 2, totalChargedCoins: BigInt(40) });
    expect(row.settledAt).not.toBeNull();
    expect(await wallet(c.id)).toEqual({ paid: 0, bonus: 0, held: 0 });
    expect(await CallEvent.select('id').where({ callId, eventType: 'LOW_BALANCE' }).first()).not.toBeNull();
    expect(await journalsBalanced('CallSession', [callId])).toEqual({ count: 2, balanced: true });
  }, 180_000);

  it('LiveKit events: duplicates ignored, out-of-order delivery measured correctly, late leave after settlement changes nothing', async () => {
    const c = customers[3]!;
    const call = await request(c, paidHost.hostId);
    await acceptCall(deps, paidHost.owner.clerkUserId, call.callId);
    const t0 = new Date(clock.getTime() + 1000);
    advance(1);
    const hostJoin = `${TAG}_hj${seq++}`;
    expect(await lk(call.callId, paidHost.owner.id, 'participant_joined', t0, hostJoin)).toBe('PROCESSED');
    expect(await lk(call.callId, paidHost.owner.id, 'participant_joined', t0, hostJoin)).toBe('DUPLICATE');
    await lk(call.callId, c.id, 'participant_joined', t0);
    advance(150);
    // Delivered late and in reverse order: the customer re-joined at +100 s after dropping at +40 s.
    await lk(call.callId, c.id, 'participant_joined', new Date(t0.getTime() + 100_000));
    await lk(call.callId, c.id, 'participant_left', new Date(t0.getTime() + 40_000));
    const ended = await endCall(deps, c.clerkUserId, call.callId);
    expect(ended).toMatchObject({ connectedSeconds: 40 + 50, billedMinutes: 2, chargedCoins: 40 });
    const eventsBefore = (await CallEvent.select('id').where({ callId: call.callId }).all()).length;
    advance(5);
    expect(await lk(call.callId, paidHost.owner.id, 'participant_left')).toBe('IGNORED');
    expect((await CallEvent.select('id').where({ callId: call.callId }).all()).length).toBe(eventsBefore);
    expect(await prismaCallStore.findCall(call.callId)).toMatchObject({ billedIntervals: 2, totalChargedCoins: BigInt(40) });
  }, 180_000);

  it('backend restart during an active call: a fresh process bills the missed minutes from PostgreSQL state', async () => {
    const c = customers[3]!;
    const callId = await connected(c, paidHost);
    advance(130); // no ticks: the API and worker were down
    const restarted = makeDeps({ ...prismaCallStore }); // new process: nothing in memory
    const report = await sweepCalls(restarted);
    expect(report.errors).toBe(0);
    expect(await prismaCallStore.findCall(callId)).toMatchObject({ status: 'ACTIVE', billedIntervals: 3 });
    advance(10);
    const ended = await endCall(restarted, c.clerkUserId, callId);
    expect(ended).toMatchObject({ connectedSeconds: 140, billedMinutes: 3, chargedCoins: 60, settled: true });
    expect(await journalsBalanced('CallSession', [callId])).toEqual({ count: 3, balanced: true });
  }, 180_000);

  it('failed settlement is retried by the sweep and settles exactly once', async () => {
    const c = customers[3]!;
    const callId = await connected(c, paidHost);
    advance(65);
    await advanceCall(deps, callId);
    // The process dies right after ending the call, before settling it.
    await prismaCallStore.transaction(async (tx) => terminate(tx, (await tx.lockCall(callId))!, 'COMPLETED', 'CUSTOMER_ENDED', c.id, clock));
    await postgresPresenceService.release(paidHost.hostId, callId);
    let failures = 1;
    const flaky: CallStore = {
      ...prismaCallStore,
      transaction: (fn) => (failures-- > 0 ? Promise.reject(new Error('simulated database outage')) : prismaCallStore.transaction(fn)),
    };
    const first = await sweepCalls(makeDeps(flaky) as EngineDeps);
    expect(first.errors).toBeGreaterThanOrEqual(1);
    expect(await prismaCallStore.findCall(callId)).toMatchObject({ settledAt: null, settlementError: 'SETTLEMENT_RETRYING' });
    const second = await sweepCalls(deps);
    expect(second.errors).toBe(0);
    const row = (await prismaCallStore.findCall(callId))!;
    expect(row.settledAt).not.toBeNull();
    expect(row).toMatchObject({ billedIntervals: 2, totalChargedCoins: BigInt(40), settlementError: null });
    expect(await HostEarning.select('id').where({ callId }).all()).toHaveLength(1);
  }, 180_000);

  /** A new funded customer (each customer may request at most 10 calls per 10 minutes). */
  async function freshCustomer(label: string) {
    const c = await person(label);
    await buy(c, pkg200);
    customers.push(c);
    return c;
  }

  it('duplicate capture of one minute in two concurrent transactions charges once', async () => {
    const c = await freshCustomer('c4');
    const callId = await connected(c, paidHost);
    const before = (await wallet(c.id))!;
    const row = (await prismaCallStore.findCall(callId))!;
    const results = await Promise.allSettled([1, 2].map(() => prismaCallStore.transaction(async (tx) => chargeInterval(tx, (await tx.lockCall(callId))!, 1))));
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const charged = results.map((r) => (r as PromiseFulfilledResult<{ charged: boolean }>).value.charged).sort();
    expect(charged).toEqual([false, true]);
    expect(await CallCharge.select('intervalNumber').where({ callId }).all()).toHaveLength(1);
    expect(await wallet(c.id)).toEqual({ ...before, paid: before.paid - 20, held: before.held - 20 });
    expect(row.reservedIntervals).toBe(1);
    advance(20);
    await endCall(deps, c.clerkUserId, callId);
    expect(await prismaCallStore.findCall(callId)).toMatchObject({ billedIntervals: 1, totalChargedCoins: BigInt(20) });
  }, 180_000);

  it('expired reservation: an unanswered paid call is MISSED, its coin hold and the host are released', async () => {
    const c = await freshCustomer('c5');
    const call = await request(c, paidHost.hostId);
    expect((await wallet(c.id))!.held).toBe(20);
    advance(46);
    expect((await advanceCall(deps, call.callId)).ended).toBe(true);
    expect(await prismaCallStore.findCall(call.callId)).toMatchObject({ status: 'MISSED' });
    expect((await wallet(c.id))!.held).toBe(0);
    expect((await postgresPresenceService.getMany([paidHost.hostId], clock)).get(paidHost.hostId)!.reserved).toBe(false);
  }, 120_000);

  it('every journal written by this run balances and no wallet is negative', async () => {
    const calls = await CallSession.select('id').where((c) => c.hostId.in(hostIds)).all();
    const result = await journalsBalanced('CallSession', calls.map((c) => c.id));
    expect(result.balanced).toBe(true);
    for (const c of customers) {
      const w = await wallet(c.id);
      if (w !== null) expect(Math.min(w.paid, w.bonus, w.held)).toBeGreaterThanOrEqual(0);
    }
    expect(await prismaFinanceStore.checkIntegrity(500)).toEqual([]);
  }, 180_000);
});
