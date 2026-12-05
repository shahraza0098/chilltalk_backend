import { beforeEach, describe, expect, it } from 'vitest';
import { createHostHandlers } from '@/server/hosts/host-handlers';
import { FakeKycStorage } from '@/server/kyc/testing/fake-kyc-storage';
import { FakeMalwareScanner } from '@/server/security/testing/fake-malware-scanner';
import { ADMIN, createKycHarness, HOST, json, OTHER_HOST, params, PLAIN_USER, type KycHarness } from '@/server/kyc/testing/kyc-harness';
import { createHostReviewHandlers } from './host-review-handlers';
import { InMemoryHostReviewStore } from './testing/in-memory-host-review-store';

const REASON = 'Your bio does not describe the topics you will host.';

describe('admin host application review', () => {
  let h: KycHarness;
  let reviews: InMemoryHostReviewStore;
  let review: ReturnType<typeof createHostReviewHandlers>;
  let hostApi: ReturnType<typeof createHostHandlers>;
  let hostId: string;

  beforeEach(() => {
    h = createKycHarness();
    reviews = new InMemoryHostReviewStore(h.users, h.hosts, h.kyc, h.adminAudit);
    review = createHostReviewHandlers({ store: h.users, audit: h.adminAudit, requireSession: h.deps.requireSession, reviews, imageStorage: new FakeKycStorage(), now: () => h.state.now });
    hostApi = createHostHandlers({
      store: h.users,
      clerk: h.deps.clerk,
      hosts: h.hosts,
      imageStorage: new FakeKycStorage(),
      scanner: new FakeMalwareScanner(),
      requireClerkUserId: h.deps.requireClerkUserId,
    });
    hostId = h.hostA.hostId;
    // A complete application: the harness seeds a PENDING profile with a bio and date of birth.
    h.hosts.patchProfile(hostId, { languages: ['en', 'hi-IN'], applicationSubmittedAt: new Date('2026-11-20T09:00:00.000Z') });
    h.hosts.patchProfile(h.hostB.hostId, { languages: ['en'], applicationSubmittedAt: new Date('2026-11-21T09:00:00.000Z') });
  });

  const profile = (id = hostId) => h.hosts.profiles().find((p) => p.id === id)!;
  const at = (id = hostId) => params('hostId', id);
  const version = (id = hostId) => profile(id).applicationVersion;
  const decisions = () => h.adminAudit.entries.filter((e) => e.entityType === 'HostProfile');
  const approve = (body: unknown = { expectedVersion: version() }, id?: string) => review.approve(json('POST', body), at(id));
  const reject = (body: unknown = { expectedVersion: version(), reason: REASON }) => review.reject(json('POST', body), at());
  const requestResubmission = (body: unknown = { expectedVersion: version(), reason: REASON }) =>
    review.requestResubmission(json('POST', body), at());

  /** Host A completes KYC and an admin approves it. */
  async function approveKyc() {
    h.as(HOST);
    await h.submitComplete();
    h.as(ADMIN);
    const kyc = h.kyc.applicationOf(hostId)!;
    expect((await h.admin.approve(json('POST', { expectedVersion: kyc.version }), params('applicationId', kyc.id))).status).toBe(200);
  }

  describe('GET /api/admin/hosts', () => {
    beforeEach(() => h.as(ADMIN));
    const list = async (query = '') => (await h.body(await review.list(new Request(`https://app.test/api/admin/hosts?${query}`)))).data;

    it('lists applications awaiting review, oldest first, with KYC status', async () => {
      await approveKyc();
      const data = await list();
      expect(data).toMatchObject({ page: 1, pageSize: 20, total: 2, totalPages: 1 });
      expect(data.items).toEqual([
        {
          hostId,
          userId: h.hostA.user.id,
          displayName: 'Asha Rao',
          status: 'PENDING',
          version: 1,
          submittedAt: '2026-11-20T09:00:00.000Z',
          reviewedAt: null,
          accountStatus: 'PENDING',
          accountInGoodStanding: true,
          kycStatus: 'APPROVED',
        },
        expect.objectContaining({ hostId: h.hostB.hostId, displayName: 'Bina Shah', kycStatus: 'NOT_SUBMITTED' }),
      ]);
      expect(JSON.stringify(data)).not.toMatch(/http|storageKey|\.pdf|email|dateOfBirth/);
    });

    it('filters, searches, sorts and paginates', async () => {
      expect((await list('sort=-submittedAt')).items.map((i: { displayName: string }) => i.displayName)).toEqual(['Bina Shah', 'Asha Rao']);
      expect((await list('q=asha')).items.map((i: { hostId: string }) => i.hostId)).toEqual([hostId]);
      expect((await list(`q=${hostId}`)).items).toHaveLength(1);
      expect((await list(`q=${h.hostB.user.clerkUserId}`)).items.map((i: { hostId: string }) => i.hostId)).toEqual([h.hostB.hostId]);
      expect((await list('q=nobody')).total).toBe(0);
      expect(await list('pageSize=1&page=2')).toMatchObject({ total: 2, totalPages: 2, items: [expect.objectContaining({ displayName: 'Bina Shah' })] });
      expect((await list('status=APPROVED')).total).toBe(0);
      h.hosts.seedProfile({ userId: h.plain.id, verificationStatus: 'NOT_SUBMITTED' });
      expect((await list('status=ALL')).total).toBe(2); // drafts are never in the queue
    });

    it.each(['status=OPEN', 'pageSize=0', 'pageSize=101', 'sort=name', 'reviewer=me'])('rejects an invalid query: %s', async (query) => {
      expect((await review.list(new Request(`https://app.test/api/admin/hosts?${query}`))).status).toBe(422);
    });
  });

  describe('GET /api/admin/hosts/:hostId', () => {
    it('returns what a reviewer needs, with documents as metadata and a link to the KYC endpoint', async () => {
      await approveKyc();
      const issuedBefore = h.storage.downloadUrlsIssued.length;
      const response = await review.getOne(json('GET'), at());
      expect(response.status).toBe(200);
      const { data } = await h.body(response);
      expect(data.application).toMatchObject({ hostId, status: 'PENDING', isApproved: false, version: 1, submittedAt: '2026-11-20T09:00:00.000Z' });
      expect(data.applicant).toEqual({
        userId: h.hostA.user.id,
        displayName: 'Asha Rao',
        email: null,
        dateOfBirth: '1994-03-02',
        ageVerified: false,
        accountStatus: 'PENDING',
        deleted: false,
        memberSince: expect.any(String),
      });
      expect(data.profile).toMatchObject({ bio: 'Host bio for KYC tests.', languages: ['en', 'hi-IN'], categories: [] });
      const kycId = h.kyc.applicationOf(hostId)!.id;
      expect(data.kyc).toMatchObject({ applicationId: kycId, status: 'APPROVED', documentsEndpoint: `/api/admin/kyc/${kycId}` });
      expect(data.kyc.documents).toEqual([
        expect.objectContaining({ documentType: 'IDENTITY_DOCUMENT_FRONT', scanStatus: 'CLEAN' }),
        expect.objectContaining({ documentType: 'SELFIE_WITH_DOCUMENT', scanStatus: 'CLEAN' }),
      ]);
      expect(data.checks).toEqual({ kycApproved: true, accountInGoodStanding: true, applicationComplete: true, missing: [], selfReview: false });
      expect(data).toMatchObject({ canDecide: true, canApprove: true, history: [] });
      // No document links or storage paths from this endpoint.
      expect(JSON.stringify(data)).not.toMatch(/https?:|storageKey|host1\/|\.pdf/);
      expect(h.storage.downloadUrlsIssued.length).toBe(issuedBefore);
    });

    it('explains why approval is not possible yet', async () => {
      h.as(ADMIN);
      h.hosts.patchProfile(hostId, { languages: [] });
      const { data } = await h.body(await review.getOne(json('GET'), at()));
      expect(data.checks).toMatchObject({ kycApproved: false, applicationComplete: false, missing: ['LANGUAGES'] });
      expect(data).toMatchObject({ canDecide: true, canApprove: false, kyc: null });
    });

    it.each([
      ['an unknown host', 'nosuchhost'],
      ['a malformed id', '../admin'],
    ])('returns 404 for %s', async (_label, id) => {
      h.as(ADMIN);
      expect((await review.getOne(json('GET'), at(id))).status).toBe(404);
    });

    it('returns 404 for a profile that was never submitted', async () => {
      h.as(ADMIN);
      const draft = h.hosts.seedProfile({ userId: h.plain.id, verificationStatus: 'NOT_SUBMITTED' });
      expect((await review.getOne(json('GET'), at(draft.id))).status).toBe(404);
    });
  });

  describe('approval', () => {
    it('approves a complete application whose KYC is approved, without touching KYC or monetization', async () => {
      await approveKyc();
      const kycBefore = h.kyc.applicationOf(hostId);
      const before = profile();
      const response = await approve({ expectedVersion: 1, note: 'Bio and KYC are both in order.' });
      expect(response.status).toBe(200);
      expect((await h.body(response)).data).toEqual({
        hostId,
        status: 'APPROVED',
        isApproved: true,
        version: 2,
        submittedAt: '2026-11-20T09:00:00.000Z',
        reviewedAt: '2026-11-22T10:00:00.000Z',
        reviewedBy: h.adminUser.id,
        decisionReason: null,
      });
      expect(decisions()).toEqual([
        expect.objectContaining({
          actorId: h.adminUser.id,
          action: 'HOST_APPLICATION_APPROVED',
          entityType: 'HostProfile',
          entityId: hostId,
          oldValues: { status: 'PENDING', isApproved: false, version: 1 },
          newValues: { status: 'APPROVED', isApproved: true, version: 2, reason: 'Bio and KYC are both in order.', applicantUserId: h.hostA.user.id },
        }),
      ]);
      // Only the review columns changed.
      const after = profile();
      for (const key of ['bio', 'languages', 'averageRating', 'totalRatings', 'applicationSubmittedAt', 'userId'] as const) {
        expect(after[key]).toEqual(before[key]);
      }
      expect(h.kyc.applicationOf(hostId)).toEqual(kycBefore);
      expect(await h.hosts.transaction((tx) => tx.findMonetizationStatus(hostId))).toBeNull();

      h.as(HOST);
      const me = (await h.body(await hostApi.getMe())).data;
      expect(me).toMatchObject({
        applicationStatus: 'APPROVED',
        access: { hasApplied: true, isApprovedHost: true, isMonetizationEligible: false },
        review: { canProceedToNextStage: true, nextStep: 'NONE', rejectionReason: null },
      });
      expect(JSON.stringify(me)).not.toContain(h.adminUser.id);
    });

    it.each([
      ['no KYC application', async () => {}, 'NOT_SUBMITTED'],
      ['KYC pending review', async () => {
        h.as(HOST);
        await h.submitComplete();
      }, 'PENDING'],
      ['rejected KYC', async () => {
        h.as(HOST);
        await h.submitComplete();
        h.as(ADMIN);
        const kyc = h.kyc.applicationOf(hostId)!;
        await h.admin.reject(json('POST', { expectedVersion: kyc.version, reason: 'The identity document was unreadable.' }), params('applicationId', kyc.id));
      }, 'REJECTED'],
    ])('refuses approval with %s', async (_label, arrange, kycStatus) => {
      await arrange();
      h.as(ADMIN);
      const response = await approve();
      expect(response.status).toBe(409);
      expect((await h.body(response)).error).toMatchObject({ code: 'HOST_APPROVAL_BLOCKED', details: { reason: 'KYC_NOT_APPROVED', kycStatus } });
      expect(profile()).toMatchObject({ verificationStatus: 'PENDING', isApproved: false });
      expect(decisions()).toEqual([]);
    });

    it.each(['SUSPENDED', 'BLOCKED'] as const)('refuses approval for a %s account', async (status) => {
      await approveKyc();
      h.users.patch(h.hostA.user.id, { status });
      const response = await approve();
      expect((await h.body(response)).error).toMatchObject({ code: 'HOST_APPROVAL_BLOCKED', details: { reason: 'ACCOUNT_RESTRICTED', accountStatus: status } });
      expect(profile().verificationStatus).toBe('PENDING');
    });

    it.each([
      ['no languages', () => h.hosts.patchProfile(hostId, { languages: [] }), ['LANGUAGES']],
      ['no bio', () => h.hosts.patchProfile(hostId, { bio: null }), ['BIO']],
      ['no date of birth', () => h.users.patch(h.hostA.user.id, { dateOfBirth: null }), ['DATE_OF_BIRTH']],
    ])('refuses an incomplete application: %s', async (_label, arrange, missing) => {
      await approveKyc();
      arrange();
      const response = await approve();
      expect((await h.body(response)).error).toMatchObject({ code: 'HOST_APPROVAL_BLOCKED', details: { reason: 'APPLICATION_INCOMPLETE', missing } });
    });

    it('forbids approving your own application', async () => {
      await approveKyc();
      h.users.patch(h.hostA.user.id, { role: 'ADMIN', status: 'ACTIVE' });
      h.as(HOST);
      const response = await approve();
      expect(response.status).toBe(403);
      expect((await h.body(response)).error?.code).toBe('HOST_SELF_REVIEW_FORBIDDEN');
      expect(profile().isApproved).toBe(false);
    });

    it.each([
      ['approve twice', () => approve({ expectedVersion: 1 }), () => approve({ expectedVersion: 2 })],
      ['approve then reject', () => approve({ expectedVersion: 1 }), () => reject({ expectedVersion: 2, reason: REASON })],
      ['reject then approve', () => reject({ expectedVersion: 1, reason: REASON }), () => approve({ expectedVersion: 2 })],
    ])('refuses a duplicate or conflicting decision: %s', async (_label, first, second) => {
      await approveKyc();
      expect((await first()).status).toBe(200);
      const before = profile();
      const response = await second();
      expect(response.status).toBe(409);
      expect((await h.body(response)).error?.code).toBe('HOST_DECISION_CONFLICT');
      expect(profile()).toEqual(before);
      expect(decisions()).toHaveLength(1);
    });

    it('refuses a decision on content the host changed after the admin loaded it', async () => {
      await approveKyc();
      const loadedVersion = version();
      h.as(HOST);
      expect((await hostApi.patchMe(json('PATCH', { bio: 'A rewritten biography after review started.' }))).status).toBe(200);
      h.as(ADMIN);
      const response = await approve({ expectedVersion: loadedVersion });
      expect(response.status).toBe(409);
      expect((await h.body(response)).error?.details).toMatchObject({ currentVersion: loadedVersion + 1 });
      expect((await approve({ expectedVersion: loadedVersion + 1 })).status).toBe(200);
    });

    it('lets exactly one of two concurrent decisions win', async () => {
      await approveKyc();
      h.users.seed({ clerkUserId: 'user_clerk_admin2', name: 'Admin Two', role: 'ADMIN', status: 'ACTIVE' });
      const first = approve({ expectedVersion: 1 });
      h.as('user_clerk_admin2');
      const second = reject({ expectedVersion: 1, reason: REASON });
      expect((await Promise.all([first, second])).map((r) => r.status).sort()).toEqual([200, 409]);
      expect(decisions()).toHaveLength(1);
    });

    it('ignores client-supplied reviewer ids and roles', async () => {
      await approveKyc();
      for (const extra of [{ reviewedBy: 'someone_else' }, { adminId: h.adminUser.id }, { role: 'ADMIN' }, { status: 'APPROVED' }]) {
        expect((await approve({ expectedVersion: 1, ...extra })).status).toBe(422);
      }
      expect(profile().verificationStatus).toBe('PENDING');
      await approve({ expectedVersion: 1 });
      expect(profile().applicationReviewedBy).toBe(h.adminUser.id);
    });

    it('returns 500 and changes nothing when the transaction fails', async () => {
      await approveKyc();
      reviews.failNextTransaction = new Error('connection reset');
      expect((await approve()).status).toBe(500);
      expect(profile()).toMatchObject({ verificationStatus: 'PENDING', applicationVersion: 1 });
      expect(decisions()).toEqual([]);
    });
  });

  describe('rejection and resubmission', () => {
    beforeEach(() => h.as(ADMIN));

    it('rejects with a reason the host sees; the host cannot reapply', async () => {
      const response = await reject();
      expect(response.status).toBe(200);
      expect(profile()).toMatchObject({ verificationStatus: 'REJECTED', isApproved: false, applicationDecisionReason: REASON, applicationReviewedBy: h.adminUser.id });
      expect(decisions()).toEqual([expect.objectContaining({ action: 'HOST_APPLICATION_REJECTED', newValues: expect.objectContaining({ reason: REASON }) })]);

      h.as(HOST);
      const me = (await h.body(await hostApi.getMe())).data;
      expect(me.review).toMatchObject({ rejectionReason: REASON, canResubmit: false, nextStep: 'NONE' });
      const reapply = await hostApi.apply(json('POST', { bio: 'Trying again with a new biography text.', languages: ['en'] }));
      expect((await h.body(reapply)).error?.code).toBe('HOST_APPLICATION_REJECTED');
    });

    it.each([
      ['no reason', { expectedVersion: 1 }],
      ['a short reason', { expectedVersion: 1, reason: 'no' }],
      ['a meaningless reason', { expectedVersion: 1, reason: '1234567890 !!!!' }],
      ['an overlong reason', { expectedVersion: 1, reason: 'x'.repeat(1001) }],
      ['no version', { reason: REASON }],
    ])('requires a meaningful reason to reject: %s', async (_label, body) => {
      expect((await reject(body)).status).toBe(422);
      expect(profile().verificationStatus).toBe('PENDING');
      expect(decisions()).toEqual([]);
    });

    it('requests corrections, accepts the resubmission and keeps the history', async () => {
      expect((await requestResubmission()).status).toBe(200);
      expect(profile()).toMatchObject({ verificationStatus: 'RESUBMISSION_REQUIRED', applicationDecisionReason: REASON, applicationVersion: 2 });

      h.as(HOST);
      const me = (await h.body(await hostApi.getMe())).data;
      expect(me).toMatchObject({
        applicationStatus: 'RESUBMISSION_REQUIRED',
        review: { resubmissionReason: REASON, canResubmit: true, nextStep: 'UPDATE_AND_RESUBMIT' },
      });
      h.state.now = new Date('2026-11-23T08:00:00.000Z');
      const resubmitted = await hostApi.apply(json('POST', { bio: 'I host conversations about classical music and travel.', languages: ['en'] }));
      expect(resubmitted.status).toBe(201);
      expect((await h.body(resubmitted)).data).toMatchObject({ applicationStatus: 'PENDING', review: { resubmissionReason: null, reviewedAt: null } });
      expect(profile()).toMatchObject({
        verificationStatus: 'PENDING',
        applicationVersion: 3,
        applicationReviewedBy: null,
        applicationDecisionReason: null,
        bio: 'I host conversations about classical music and travel.',
      });

      h.as(ADMIN);
      const detail = (await h.body(await review.getOne(json('GET'), at()))).data;
      expect(detail.history).toEqual([
        expect.objectContaining({ action: 'HOST_APPLICATION_RESUBMISSION_REQUESTED', actorId: h.adminUser.id, newValues: expect.objectContaining({ reason: REASON }) }),
      ]);
      expect(detail.application).toMatchObject({ status: 'PENDING', version: 3 });
    });

    it('does not let a pending application be resubmitted over itself', async () => {
      h.as(HOST);
      const response = await hostApi.apply(json('POST', { bio: 'Another biography for my application.', languages: ['en'] }));
      expect((await h.body(response)).error?.code).toBe('HOST_APPLICATION_EXISTS');
    });

    it('refuses decisions on applications that are not awaiting review', async () => {
      await requestResubmission();
      for (const response of [await approve({ expectedVersion: 2 }), await reject({ expectedVersion: 2, reason: REASON })]) {
        expect(response.status).toBe(409);
        expect((await h.body(response)).error).toMatchObject({ code: 'HOST_DECISION_CONFLICT', details: { status: 'RESUBMISSION_REQUIRED' } });
      }
    });
  });

  describe('security', () => {
    it.each([HOST, OTHER_HOST, PLAIN_USER])('refuses non-admin %s on every endpoint before reading input', async (caller) => {
      h.as(caller);
      const responses = [
        await review.list(new Request('https://app.test/api/admin/hosts?status=NOPE')),
        await review.getOne(json('GET'), at()),
        await review.approve(json('POST', '{not json'), at()),
        await review.reject(json('POST', { expectedVersion: 1, reason: REASON }), at()),
        await review.requestResubmission(json('POST', { expectedVersion: 1, reason: REASON }), at()),
      ];
      for (const response of responses) expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
      expect(profile().verificationStatus).toBe('PENDING');
    });

    it('refuses unauthenticated callers', async () => {
      h.as(null);
      expect((await review.list(json('GET'))).status).toBe(401);
      expect((await approve()).status).toBe(401);
    });

    it('refuses a demoted or suspended admin', async () => {
      h.as(ADMIN);
      h.users.patch(h.adminUser.id, { status: 'SUSPENDED' });
      expect((await h.body(await approve())).error?.code).toBe('ADMIN_REQUIRED');
      expect(h.adminAudit.entries).toEqual([expect.objectContaining({ action: 'ADMIN_ACCESS_DENIED_RESTRICTED' })]);
      h.users.patch(h.adminUser.id, { status: 'ACTIVE', role: 'CUSTOMER' });
      expect((await h.body(await review.list(json('GET')))).error?.code).toBe('ADMIN_REQUIRED');
    });

    it('re-checks admin rights inside the decision transaction', async () => {
      await approveKyc();
      // The role is revoked after requireAdmin passed but before the decision is written.
      const original = reviews.transaction.bind(reviews);
      reviews.transaction = ((fn) => {
        h.users.patch(h.adminUser.id, { role: 'CUSTOMER' });
        return original(fn);
      }) as typeof reviews.transaction;
      const response = await approve();
      expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
      expect(profile().verificationStatus).toBe('PENDING');
      expect(decisions()).toEqual([]);
    });

    it('does not let hosts change their own application status', async () => {
      h.as(HOST);
      for (const body of [{ verificationStatus: 'APPROVED' }, { isApproved: true }, { applicationReviewedBy: 'me' }, { applicationVersion: 99 }]) {
        expect((await hostApi.patchMe(json('PATCH', body))).status).toBe(422);
      }
      expect(profile()).toMatchObject({ verificationStatus: 'PENDING', isApproved: false, applicationVersion: 1 });
    });
  });
});
