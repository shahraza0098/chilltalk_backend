import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarketplaceWorld, jsonRequest, type MarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import { createAdminPricingHandlers, createPricingHandlers } from './pricing-handlers';
import { coinsPerInterval, createPricingSchema, snapshotPricing, splitIntervalCharge, type PricingVersion } from './pricing-rules';

const version: PricingVersion = {
  id: 'price1',
  version: 1,
  audioCoinsPerMinute: 20,
  videoCoinsPerMinute: 30,
  coinValuePaise: 100,
  platformCommissionBps: 3000,
  billingIntervalSeconds: 60,
  effectiveFrom: new Date('2026-11-01T00:00:00.000Z'),
  createdBy: 'admin',
  reason: 'Initial pricing',
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
};

describe('pricing arithmetic', () => {
  it('snapshots a paid call from the version, as integers', () => {
    expect(snapshotPricing(version, 'AUDIO', 'PAID')).toEqual({
      pricingVersionId: 'price1',
      ratePerMinuteCoins: BigInt(20),
      coinValuePaise: BigInt(100),
      commissionBps: 3000,
      billingIntervalSec: 60,
    });
    expect(snapshotPricing(version, 'VIDEO', 'PAID').ratePerMinuteCoins).toBe(BigInt(30));
  });

  it('snapshots free qualification calls at zero, with no version and no commission', () => {
    expect(snapshotPricing(version, 'VIDEO', 'FREE_QUALIFICATION')).toEqual({
      pricingVersionId: null,
      ratePerMinuteCoins: BigInt(0),
      coinValuePaise: BigInt(0),
      commissionBps: 0,
      billingIntervalSec: 60,
    });
    expect(snapshotPricing(null, 'AUDIO', 'FREE_QUALIFICATION').ratePerMinuteCoins).toBe(BigInt(0));
    expect(() => snapshotPricing(null, 'AUDIO', 'PAID')).toThrow();
  });

  it('splits a charged interval into host and platform paise that always add up', () => {
    // 20 coins x 100 paise = 2000 paise; host 70% = 1400, platform 600.
    expect(splitIntervalCharge(snapshotPricing(version, 'AUDIO', 'PAID'))).toEqual({
      coins: BigInt(20),
      grossPaise: BigInt(2000),
      hostPaise: BigInt(1400),
      platformPaise: BigInt(600),
    });
    // Rounding: 7 coins x 13 paise = 91; host 66.67% of 91 = 60.67 -> 60 (down), platform 31.
    const odd = splitIntervalCharge({ pricingVersionId: 'x', ratePerMinuteCoins: BigInt(7), coinValuePaise: BigInt(13), commissionBps: 3333, billingIntervalSec: 60 });
    expect(odd).toEqual({ coins: BigInt(7), grossPaise: BigInt(91), hostPaise: BigInt(60), platformPaise: BigInt(31) });
    for (let bps = 0; bps <= 10_000; bps += 777) {
      const r = splitIntervalCharge({ pricingVersionId: 'x', ratePerMinuteCoins: BigInt(37), coinValuePaise: BigInt(91), commissionBps: bps, billingIntervalSec: 60 });
      expect(r.hostPaise + r.platformPaise).toBe(r.grossPaise);
      expect(r.hostPaise >= BigInt(0) && r.platformPaise >= BigInt(0)).toBe(true);
    }
  });

  it('charges whole coins per interval and refuses fractions', () => {
    expect(coinsPerInterval(BigInt(20), 30)).toBe(BigInt(10));
    expect(() => coinsPerInterval(BigInt(25), 30)).toThrow();
  });

  it('validates prices as bounded integers with whole coins per interval', () => {
    const valid = { expectedLatestVersion: 0, audioCoinsPerMinute: 20, videoCoinsPerMinute: 30, coinValuePaise: 100, platformCommissionBps: 3000, billingIntervalSeconds: 60, reason: 'Launch pricing for India.' };
    expect(createPricingSchema.safeParse(valid).success).toBe(true);
    for (const change of [
      { audioCoinsPerMinute: 0 },
      { audioCoinsPerMinute: -5 },
      { audioCoinsPerMinute: 20.5 },
      { videoCoinsPerMinute: '30' },
      { platformCommissionBps: 10_001 },
      { platformCommissionBps: -1 },
      { coinValuePaise: 0 },
      { billingIntervalSeconds: 5 },
      { audioCoinsPerMinute: 25, billingIntervalSeconds: 30 },
      { reason: 'short' },
      { hostShareBps: 7000 },
      { effectiveFrom: 'tomorrow' },
    ]) {
      expect(createPricingSchema.safeParse({ ...valid, ...change }).success).toBe(false);
    }
  });
});

describe('pricing endpoints', () => {
  let w: MarketplaceWorld;
  let admin: ReturnType<MarketplaceWorld['admin']>;
  let adminApi: ReturnType<typeof createAdminPricingHandlers>;
  let publicApi: ReturnType<typeof createPricingHandlers>;
  const input = (values: Record<string, unknown> = {}) => ({
    expectedLatestVersion: 0,
    audioCoinsPerMinute: 20,
    videoCoinsPerMinute: 30,
    coinValuePaise: 100,
    platformCommissionBps: 3000,
    billingIntervalSeconds: 60,
    reason: 'Launch pricing for India.',
    ...values,
  });
  const create = async (values: Record<string, unknown> = {}) => {
    const res = await adminApi.create(jsonRequest('https://app.test', input(values)));
    return { status: res.status, body: await res.json() };
  };

  beforeEach(() => {
    w = createMarketplaceWorld();
    admin = w.admin();
    adminApi = createAdminPricingHandlers(w.deps);
    publicApi = createPricingHandlers(w.deps);
  });

  it('has no prices until an admin sets them (no defaults in code)', async () => {
    w.signIn(w.user());
    expect((await (await publicApi.get()).json()).data).toEqual({ configured: false });
  });

  it('creates versioned pricing and shows customers the rates only', async () => {
    w.signIn(admin);
    const { status, body } = await create();
    expect(status).toBe(201);
    expect(body.data).toMatchObject({ version: 1, platformCommissionBps: 3000, hostShareBps: 7000, createdBy: admin.id });

    w.signIn(w.user());
    const pub = (await (await publicApi.get()).json()).data;
    expect(pub).toEqual({ configured: true, version: 1, audioCoinsPerMinute: 20, videoCoinsPerMinute: 30, billingIntervalSeconds: 60, effectiveFrom: expect.any(String) });
    expect(JSON.stringify(pub)).not.toMatch(/commission|coinValue|createdBy|reason/i);
  });

  it('audits every change with the previous and new values', async () => {
    w.signIn(admin);
    await create();
    await create({ expectedLatestVersion: 1, audioCoinsPerMinute: 25 });
    const audit = w.market.audit();
    expect(audit.map((a) => a.action)).toEqual(['PRICING_UPDATED', 'PRICING_UPDATED']);
    expect(audit[1]).toMatchObject({ actorId: admin.id, entityType: 'PricingVersion', oldValues: { version: 1, audioCoinsPerMinute: 20 }, newValues: { version: 2, audioCoinsPerMinute: 25 } });
  });

  it('refuses a stale expected version and concurrent updates from the same version', async () => {
    w.signIn(admin);
    await create();
    expect((await create({ expectedLatestVersion: 0 })).status).toBe(409);
    const results = await Promise.all([create({ expectedLatestVersion: 1, audioCoinsPerMinute: 40 }), create({ expectedLatestVersion: 1, audioCoinsPerMinute: 50 })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(w.market.pricingVersions()).toHaveLength(2);
  });

  it('schedules future versions, refuses the past and going backwards', async () => {
    w.signIn(admin);
    const future = new Date(w.clock().getTime() + 86_400_000).toISOString();
    expect((await create({ effectiveFrom: future, audioCoinsPerMinute: 40 })).status).toBe(201);
    expect((await (await adminApi.get()).json()).data).toMatchObject({ current: null, scheduled: [{ version: 1 }], latestVersion: 1 });
    expect((await create({ expectedLatestVersion: 1, effectiveFrom: new Date(w.clock().getTime() - 3_600_000).toISOString() })).status).toBe(422);
    expect((await create({ expectedLatestVersion: 1 })).status).toBe(409); // now is before the scheduled version
    expect((await create({ expectedLatestVersion: 1, effectiveFrom: new Date(w.clock().getTime() + 91 * 86_400_000).toISOString() })).status).toBe(422);
    w.advance(86_400_000 + 1000);
    expect((await (await adminApi.get()).json()).data.current).toMatchObject({ version: 1, audioCoinsPerMinute: 40 });
  });

  it('keeps an existing call snapshot unchanged when pricing changes later', async () => {
    w.signIn(admin);
    await create();
    const snapshot = snapshotPricing(await w.deps.pricing.findCurrent(w.clock()), 'AUDIO', 'PAID');
    const frozen = structuredClone(snapshot);
    await create({ expectedLatestVersion: 1, audioCoinsPerMinute: 60 });
    expect(snapshot).toEqual(frozen);
    expect(snapshot.ratePerMinuteCoins).toBe(BigInt(20));
    expect((await w.deps.pricing.findCurrent(w.clock()))!.audioCoinsPerMinute).toBe(60);
    expect(w.market.pricingVersions().find((v) => v.version === 1)!.audioCoinsPerMinute).toBe(20);
  });

  it('is admin-only for reads and writes, checked before the body is read', async () => {
    w.signIn(w.user());
    expect((await adminApi.get()).status).toBe(403);
    const res = await adminApi.create(jsonRequest('https://app.test', 'garbage'));
    expect(res.status).toBe(403);
    w.signIn(null);
    expect((await adminApi.create(jsonRequest('https://app.test', input()))).status).toBe(401);
    expect((await publicApi.get()).status).toBe(401);
    expect(w.market.pricingVersions()).toEqual([]);
  });

  it('re-checks the admin role inside the transaction', async () => {
    w.signIn(admin);
    const original = w.market.pricing.transaction.bind(w.market.pricing);
    vi.spyOn(w.market.pricing, 'transaction').mockImplementationOnce((fn) => {
      w.users.patch(admin.id, { status: 'SUSPENDED' });
      return original(fn);
    });
    expect((await create()).status).toBe(403);
    expect(w.market.pricingVersions()).toEqual([]);
  });
});
