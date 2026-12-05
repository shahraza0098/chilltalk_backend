import { beforeEach, describe, expect, it } from 'vitest';
import { createDiscoveryHandlers } from '@/server/discovery/discovery-handlers';
import { createMarketplaceWorld, jsonRequest, params, type MarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import { evaluateCallEligibility } from './call-eligibility';

describe('call eligibility', () => {
  let w: MarketplaceWorld;
  let customer: ReturnType<MarketplaceWorld['user']>;

  /** An approved, verified host who is online and accepting calls. */
  async function readyHost(options: Parameters<MarketplaceWorld['host']>[0] = {}) {
    const h = w.host({ ...options, settings: { acceptingCalls: true, ...options.settings } });
    await w.online(h.hostId);
    return h;
  }
  const evaluate = (hostId: string, callType: 'AUDIO' | 'VIDEO' = 'AUDIO', who = customer) =>
    evaluateCallEligibility(w.deps, { customer: who, hostId, callType });

  beforeEach(() => {
    w = createMarketplaceWorld();
    customer = w.user({ name: 'Customer' });
  });

  it('allows a free qualification call with an eligible host that is not monetized', async () => {
    const h = await readyHost();
    expect(await evaluate(h.hostId)).toEqual({
      eligible: true,
      reasons: [],
      hostGaps: [],
      billingMode: 'FREE_QUALIFICATION',
      pricing: { pricingVersionId: null, ratePerMinuteCoins: BigInt(0), coinValuePaise: BigInt(0), commissionBps: 0, billingIntervalSec: 60 },
      requiresBalanceCheck: false,
    });
  });

  it('allows a paid call with a monetized host and snapshots current pricing', async () => {
    const price = await w.seedPricing();
    const h = await readyHost({ monetization: 'ACTIVE' });
    const result = await evaluate(h.hostId, 'VIDEO');
    expect(result).toMatchObject({ eligible: true, billingMode: 'PAID', requiresBalanceCheck: true });
    expect(result.pricing).toEqual({ pricingVersionId: price.id, ratePerMinuteCoins: BigInt(30), coinValuePaise: BigInt(100), commissionBps: 3000, billingIntervalSec: 60 });
  });

  it('refuses a paid call when no pricing is configured', async () => {
    const h = await readyHost({ monetization: 'ACTIVE' });
    expect(await evaluate(h.hostId)).toMatchObject({ eligible: false, reasons: ['PRICING_NOT_CONFIGURED'], billingMode: 'PAID', pricing: null });
  });

  it.each<[string, Parameters<MarketplaceWorld['host']>[0], string[]]>([
    ['unapproved host', { profile: { verificationStatus: 'PENDING', isApproved: false } }, ['APPLICATION_NOT_APPROVED']],
    ['KYC-pending host', { kyc: 'PENDING' }, ['KYC_NOT_APPROVED']],
    ['suspended host', { owner: { status: 'SUSPENDED' } }, ['ACCOUNT_RESTRICTED']],
    ['host removed by an admin', { hidden: true }, ['REMOVED_BY_ADMIN']],
  ])('refuses a call to an %s', async (_label, options, gaps) => {
    const h = await readyHost(options);
    const result = await evaluate(h.hostId);
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain('HOST_NOT_DISCOVERABLE');
    expect(result.hostGaps).toEqual(gaps);
  });

  it('refuses a call while monetization is suspended', async () => {
    const h = await readyHost({ monetization: 'SUSPENDED' });
    expect((await evaluate(h.hostId)).reasons).toEqual(['MONETIZATION_SUSPENDED']);
  });

  it('refuses suspended customers, self-calls and blocked pairs', async () => {
    const h = await readyHost();
    expect((await evaluate(h.hostId, 'AUDIO', w.user({ status: 'SUSPENDED' }))).reasons).toEqual(['CUSTOMER_RESTRICTED']);
    expect((await evaluate(h.hostId, 'AUDIO', w.user({ deletedAt: new Date() }))).reasons).toEqual(['CUSTOMER_RESTRICTED']);
    expect((await evaluate(h.hostId, 'AUDIO', h.owner)).reasons).toEqual(['SELF_CALL']);
    w.market.block(h.owner.id, customer.id);
    expect((await evaluate(h.hostId)).reasons).toEqual(['BLOCKED']);
  });

  it('refuses offline, busy, not-accepting and disabled call types, collecting every reason', async () => {
    const offline = w.host({ settings: { acceptingCalls: true } });
    expect((await evaluate(offline.hostId)).reasons).toEqual(['HOST_OFFLINE']);

    const busy = await readyHost();
    await w.presence.reserve(busy.hostId, 'call_other', w.clock(), 60);
    expect((await evaluate(busy.hostId)).reasons).toEqual(['HOST_BUSY']);

    const resting = w.host({ settings: { acceptingCalls: false, videoEnabled: false } });
    expect((await evaluate(resting.hostId, 'VIDEO')).reasons).toEqual(['CALL_TYPE_DISABLED', 'HOST_NOT_ACCEPTING_CALLS', 'HOST_OFFLINE']);

    w.advance(91_000);
    const stale = await evaluate(busy.hostId);
    expect(stale.reasons).toEqual(['HOST_OFFLINE']); // heartbeat and the 60 s reservation both expired
  });

  it('reports a missing host without evaluating anything else', async () => {
    expect(await evaluate('nosuchhost')).toMatchObject({ eligible: false, reasons: ['HOST_NOT_FOUND'], billingMode: null, pricing: null });
  });

  describe('GET /api/hosts/:hostId/call-eligibility', () => {
    let api: ReturnType<typeof createDiscoveryHandlers>;
    const get = async (hostId: string, query = '?callType=AUDIO') => {
      const res = await api.callEligibility(jsonRequest(`https://app.test/api/hosts/${hostId}/call-eligibility${query}`), params({ hostId }));
      return { status: res.status, body: await res.json() };
    };

    beforeEach(() => {
      api = createDiscoveryHandlers(w.deps);
      w.signIn(customer);
    });

    it('returns the rate in coins, never commission or coin value', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      const { status, body } = await get(h.hostId);
      expect(status).toBe(200);
      expect(body.data).toEqual({
        hostId: h.hostId,
        callType: 'AUDIO',
        eligible: true,
        reasons: [],
        billingMode: 'PAID',
        free: false,
        ratePerMinuteCoins: 20,
        billingIntervalSeconds: 60,
        requiresBalanceCheck: true,
      });
    });

    it('is 404 for hosts the customer cannot see, so it never reveals a block or a private status', async () => {
      const pending = await readyHost({ kyc: 'PENDING' });
      const blocker = await readyHost();
      w.market.block(blocker.owner.id, customer.id);
      for (const id of [pending.hostId, blocker.hostId, 'nosuchhost']) expect((await get(id)).status).toBe(404);
    });

    it('validates the call type and requires a session', async () => {
      const h = await readyHost();
      expect((await get(h.hostId, '?callType=SCREEN')).status).toBe(422);
      expect((await get(h.hostId, '')).status).toBe(422);
      w.signIn(null);
      expect((await get(h.hostId)).status).toBe(401);
    });
  });
});
