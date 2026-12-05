import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarketplaceWorld, jsonRequest, params, type MarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import { createAdminMonetizationHandlers, createHostMonetizationHandlers } from './monetization-handlers';

describe('monetization', () => {
  let w: MarketplaceWorld;
  let admin: ReturnType<MarketplaceWorld['admin']>;
  let hostApi: ReturnType<typeof createHostMonetizationHandlers>;
  let adminApi: ReturnType<typeof createAdminMonetizationHandlers>;

  const res = async (pending: Response | Promise<Response>) => {
    const response = await pending;
    return { status: response.status, body: await response.json() };
  };
  const decide = (kind: 'activate' | 'reject' | 'suspend', hostId: string, body: Record<string, unknown>) =>
    res(
      kind === 'activate'
        ? adminApi.activate(jsonRequest('https://app.test', body), params({ hostId }))
        : kind === 'reject'
          ? adminApi.reject(jsonRequest('https://app.test', body), params({ hostId }))
          : adminApi.suspend(jsonRequest('https://app.test', body), params({ hostId })),
    );
  const reason = 'Repeated calls from a single customer look staged.';

  /** A host who completed qualification, optionally with a pending review request. */
  function qualifiedHost(options: Parameters<MarketplaceWorld['host']>[0] & { completedSeconds?: number; requested?: boolean } = {}) {
    const h = w.host(options);
    const seconds = options.completedSeconds ?? 3600;
    w.market.seedQualification(h.hostId, { completedSeconds: seconds, status: seconds >= 3600 ? 'QUALIFICATION_COMPLETED' : 'QUALIFYING' });
    if (options.requested) w.market.seedMonetization(h.hostId, { status: 'PENDING_REVIEW', version: 1 });
    return h;
  }

  beforeEach(() => {
    w = createMarketplaceWorld();
    admin = w.admin();
    hostApi = createHostMonetizationHandlers(w.deps);
    adminApi = createAdminMonetizationHandlers(w.deps);
  });

  describe('host: qualification progress and review request', () => {
    it('shows zero progress before any call', async () => {
      const h = w.host();
      w.signIn(h.owner);
      expect((await res(hostApi.qualificationMe())).body.data).toEqual({
        status: 'NOT_STARTED',
        requiredSeconds: 3600,
        completedSeconds: 0,
        remainingSeconds: 3600,
        startedAt: null,
        completedAt: null,
        monetization: null,
        canRequestMonetization: false,
        monetizationBlockers: ['QUALIFICATION_INCOMPLETE'],
      });
    });

    it('refuses a review request before 3,600 seconds', async () => {
      const h = qualifiedHost({ completedSeconds: 3599 });
      w.signIn(h.owner);
      const { status, body } = await res(hostApi.requestReview());
      expect(status).toBe(409);
      expect(body.error).toMatchObject({ code: 'MONETIZATION_NOT_ELIGIBLE', details: { gaps: ['QUALIFICATION_INCOMPLETE'] } });
      expect(w.market.monetizationOf(h.hostId)).toBeUndefined();
    });

    it('accepts a request once qualified, idempotently', async () => {
      const h = qualifiedHost();
      w.signIn(h.owner);
      expect((await res(hostApi.qualificationMe())).body.data.canRequestMonetization).toBe(true);
      const first = await res(hostApi.requestReview());
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ status: 'PENDING_REVIEW', reason: null });
      expect(JSON.stringify(first.body)).not.toContain('decidedBy');
      await res(hostApi.requestReview());
      expect(w.market.monetizationOf(h.hostId)).toMatchObject({ status: 'PENDING_REVIEW', version: 1 });
    });

    it('needs KYC approved and the account in good standing', async () => {
      const kycPending = qualifiedHost({ kyc: 'PENDING' });
      w.signIn(kycPending.owner);
      expect((await res(hostApi.requestReview())).body.error.details.gaps).toEqual(['KYC_NOT_APPROVED']);
      const unapproved = qualifiedHost({ profile: { verificationStatus: 'UNDER_REVIEW', isApproved: false } });
      w.signIn(unapproved.owner);
      expect((await res(hostApi.requestReview())).body.error.code).toBe('HOST_NOT_APPROVED');
    });

    it('lets a rejected host ask again and shows them the reason', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      await decide('reject', h.hostId, { expectedVersion: 1, reason });
      w.signIn(h.owner);
      const view = (await res(hostApi.qualificationMe())).body.data;
      expect(view.monetization).toMatchObject({ status: 'REJECTED', reason });
      expect(view.canRequestMonetization).toBe(true);
      expect((await res(hostApi.requestReview())).body.data.status).toBe('PENDING_REVIEW');
      expect(w.market.monetizationOf(h.hostId)!.version).toBe(3);
    });
  });

  describe('admin: activation', () => {
    it('activates a qualified, verified, approved host in good standing', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      const { status, body } = await decide('activate', h.hostId, { expectedVersion: 1 });
      expect(status).toBe(200);
      expect(body.data).toMatchObject({ status: 'ACTIVE', version: 2, decidedBy: admin.id, activatedAt: w.clock().toISOString() });
      w.signIn(h.owner);
      expect((await res(hostApi.qualificationMe())).body.data.monetization.status).toBe('ACTIVE');
    });

    it('writes an immutable audit entry and changes nothing but the monetization row', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      const before = JSON.parse(w.market.snapshot());
      await decide('activate', h.hostId, { expectedVersion: 1, note: 'All checks passed after review.' });
      const after = JSON.parse(w.market.snapshot());
      for (const key of Object.keys(before)) {
        if (key === 'monetization' || key === 'audit') continue;
        expect(after[key]).toEqual(before[key]);
      }
      expect(w.market.audit()).toEqual([
        expect.objectContaining({
          actorId: admin.id,
          action: 'MONETIZATION_ACTIVATED',
          entityType: 'HostMonetization',
          entityId: h.hostId,
          oldValues: { status: 'PENDING_REVIEW', version: 1 },
          newValues: expect.objectContaining({ status: 'ACTIVE', version: 2, completedSeconds: 3600, kycStatus: 'APPROVED' }),
        }),
      ]);
    });

    it.each<[string, Parameters<typeof qualifiedHost>[0], string]>([
      ['qualification is incomplete', { completedSeconds: 3599 }, 'QUALIFICATION_INCOMPLETE'],
      ['KYC is pending', { kyc: 'PENDING' }, 'KYC_NOT_APPROVED'],
      ['the host application is pending', { profile: { verificationStatus: 'UNDER_REVIEW', isApproved: false } }, 'APPLICATION_NOT_APPROVED'],
      ['the host is suspended', { owner: { status: 'SUSPENDED' } }, 'ACCOUNT_RESTRICTED'],
      ['the host was removed by an admin', { hidden: true }, 'REMOVED_BY_ADMIN'],
    ])('refuses activation when %s', async (_label, options, gap) => {
      const h = qualifiedHost({ ...options, requested: true });
      w.signIn(admin);
      const { status, body } = await decide('activate', h.hostId, { expectedVersion: 1 });
      expect(status).toBe(409);
      expect(body.error.code).toBe('MONETIZATION_NOT_ELIGIBLE');
      expect(body.error.details.gaps).toContain(gap);
      expect(w.market.monetizationOf(h.hostId)!.status).toBe('PENDING_REVIEW');
      expect(w.market.audit()).toEqual([]);
    });

    it('re-checks conditions inside the transaction (KYC reopened after the admin loaded the page)', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      expect((await res(adminApi.getOne(jsonRequest('https://app.test'), params({ hostId: h.hostId })))).body.data.canActivate).toBe(true);
      w.market.setKyc(h.hostId, 'PENDING');
      expect((await decide('activate', h.hostId, { expectedVersion: 1 })).status).toBe(409);
    });

    it('refuses a duplicate activation and a stale version', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      expect((await decide('activate', h.hostId, { expectedVersion: 0 })).status).toBe(409);
      const results = await Promise.all([decide('activate', h.hostId, { expectedVersion: 1 }), decide('activate', h.hostId, { expectedVersion: 1 })]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const again = await decide('activate', h.hostId, { expectedVersion: 2 });
      expect(again.status).toBe(409);
      expect(again.body.error.message).toBe('Monetization is already active.');
      expect(w.market.audit()).toHaveLength(1);
    });

    it('requires a review request to exist', async () => {
      const h = qualifiedHost();
      w.signIn(admin);
      expect((await decide('activate', h.hostId, { expectedVersion: 0 })).status).toBe(404);
    });

    it('rejects with a reason and suspends an active host, who then cannot take calls', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      expect((await decide('reject', h.hostId, { expectedVersion: 1 })).status).toBe(422);
      expect((await decide('suspend', h.hostId, { expectedVersion: 1, reason })).status).toBe(409);
      await decide('activate', h.hostId, { expectedVersion: 1 });
      expect((await decide('suspend', h.hostId, { expectedVersion: 2, reason })).body.data).toMatchObject({ status: 'SUSPENDED', decisionReason: reason });
      const facts = (await w.deps.discovery.loadFacts([h.hostId])).get(h.hostId)!;
      expect(facts.monetizationStatus).toBe('SUSPENDED');
      // Reinstating is an activation from SUSPENDED, with every condition re-checked.
      expect((await decide('activate', h.hostId, { expectedVersion: 3 })).body.data.status).toBe('ACTIVE');
      expect(w.market.audit().map((a) => a.action)).toEqual(['MONETIZATION_ACTIVATED', 'MONETIZATION_SUSPENDED', 'MONETIZATION_ACTIVATED']);
    });

    it('forbids deciding on your own host profile', async () => {
      const own = w.hosts.seedProfile({ userId: admin.id, verificationStatus: 'APPROVED', isApproved: true, bio: 'x'.repeat(30), languages: ['en'] });
      w.market.setKyc(own.id, 'APPROVED');
      w.market.seedQualification(own.id, { completedSeconds: 3600, status: 'QUALIFICATION_COMPLETED' });
      w.market.seedMonetization(own.id, { status: 'PENDING_REVIEW', version: 1 });
      w.signIn(admin);
      const { status, body } = await decide('activate', own.id, { expectedVersion: 1 });
      expect(status).toBe(403);
      expect(body.error.code).toBe('MONETIZATION_SELF_REVIEW_FORBIDDEN');
    });

    it('is admin-only, checked before input, and re-checked under lock', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(h.owner);
      expect((await decide('activate', h.hostId, { expectedVersion: 1 })).status).toBe(403);
      expect((await res(adminApi.list(jsonRequest('https://app.test/api/admin/monetization')))).status).toBe(403);
      w.signIn(null);
      expect((await decide('activate', h.hostId, { expectedVersion: 1 })).status).toBe(401);

      w.signIn(admin);
      const original = w.market.monetization.transaction.bind(w.market.monetization);
      vi.spyOn(w.market.monetization, 'transaction').mockImplementationOnce((fn) => {
        w.users.patch(admin.id, { role: 'CUSTOMER' });
        return original(fn);
      });
      expect((await decide('activate', h.hostId, { expectedVersion: 1 })).status).toBe(403);
      expect(w.market.monetizationOf(h.hostId)!.status).toBe('PENDING_REVIEW');
    });

    it('rolls back the decision and its audit entry together', async () => {
      const h = qualifiedHost({ requested: true });
      w.signIn(admin);
      w.market.failNextCommit = new Error('connection lost');
      expect((await decide('activate', h.hostId, { expectedVersion: 1 })).status).toBe(500);
      expect(w.market.monetizationOf(h.hostId)!.status).toBe('PENDING_REVIEW');
      expect(w.market.audit()).toEqual([]);
    });
  });

  describe('admin: queue and detail', () => {
    it('lists pending reviews with progress, and the detail shows calls, flags and checks', async () => {
      const ready = qualifiedHost({ name: 'Ready', requested: true });
      qualifiedHost({ name: 'Not asked' });
      const active = qualifiedHost({ name: 'Active' });
      w.market.seedMonetization(active.hostId, { status: 'ACTIVE' });
      w.signIn(admin);
      const queue = (await res(adminApi.list(jsonRequest('https://app.test/api/admin/monetization')))).body.data;
      expect(queue.items.map((i: { hostId: string }) => i.hostId)).toEqual([ready.hostId]);
      expect(queue.items[0]).toMatchObject({ status: 'PENDING_REVIEW', eligible: true, qualification: { completedSeconds: 3600 }, host: { kycStatus: 'APPROVED' } });
      expect((await res(adminApi.list(jsonRequest('https://app.test/api/admin/monetization?status=ALL')))).body.data.total).toBe(2);
      expect((await res(adminApi.list(jsonRequest('https://app.test/api/admin/monetization?status=ODD')))).status).toBe(422);

      const detail = (await res(adminApi.getOne(jsonRequest('https://app.test'), params({ hostId: ready.hostId })))).body.data;
      expect(detail).toMatchObject({
        host: { hostId: ready.hostId, applicationStatus: 'APPROVED', kycStatus: 'APPROVED', accountInGoodStanding: true },
        qualification: { completedSeconds: 3600, summary: { settledCalls: 0 } },
        checks: { gaps: [], selfReview: false },
        canActivate: true,
        canReject: true,
        canSuspend: false,
      });
      expect((await res(adminApi.getOne(jsonRequest('https://app.test'), params({ hostId: 'nosuchhost' })))).status).toBe(404);
    });
  });
});
