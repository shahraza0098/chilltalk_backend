import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, createKycHarness, HOST, json, OTHER_HOST, params, PLAIN_USER, type KycHarness } from './testing/kyc-harness';

const REASON = 'The selfie is blurred and the document number is unreadable.';

describe('admin KYC review', () => {
  let h: KycHarness;
  let applicationId: string;

  beforeEach(async () => {
    h = createKycHarness();
    await h.submitComplete(); // host A: PENDING, version 1
    applicationId = h.kyc.applicationOf(h.hostA.hostId)!.id;
    h.as(ADMIN);
  });

  const at = (id = applicationId) => params('applicationId', id);
  const approve = (body: unknown = { expectedVersion: 1 }, id?: string) => h.admin.approve(json('POST', body), at(id));
  const reject = (body: unknown = { expectedVersion: 1, reason: REASON }, id?: string) => h.admin.reject(json('POST', body), at(id));
  const requestResubmission = (body: unknown = { expectedVersion: 1, reason: REASON, documentTypes: ['SELFIE_WITH_DOCUMENT'] }) =>
    h.admin.requestResubmission(json('POST', body), at());
  const decisions = () => h.kyc.audit().filter((e) => ['APPROVED', 'REJECTED', 'RESUBMISSION_REQUESTED'].includes(e.action));
  const application = () => h.kyc.applicationOf(h.hostA.hostId)!;

  describe('authorization', () => {
    it.each([
      ['a host', HOST],
      ['a plain user', PLAIN_USER],
    ])('refuses %s on every admin endpoint', async (_label, clerkUserId) => {
      h.as(clerkUserId);
      const responses = [
        await h.admin.list(json('GET')),
        await h.admin.getOne(json('GET'), at()),
        await approve(),
        await reject(),
        await requestResubmission(),
      ];
      for (const response of responses) {
        expect(response.status).toBe(403);
        expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
      }
      expect(h.storage.downloadUrlsIssued).toHaveLength(0);
      expect(application().status).toBe('PENDING');
      expect(decisions()).toHaveLength(0);
    });

    it('refuses unauthenticated callers', async () => {
      h.as(null);
      expect((await h.admin.list(json('GET'))).status).toBe(401);
      expect((await h.admin.getOne(json('GET'), at())).status).toBe(401);
      expect((await approve()).status).toBe(401);
    });

    it.each([
      ['suspended', { status: 'SUSPENDED' as const }],
      ['deleted', { deletedAt: new Date() }],
    ])('refuses a %s admin', async (_label, values) => {
      h.users.seed({ clerkUserId: 'user_clerk_admin2', name: 'Admin Two', role: 'ADMIN', ...values });
      h.as('user_clerk_admin2');
      expect((await h.admin.list(json('GET'))).status).toBe(403);
      expect((await approve()).status).toBe(403);
    });

    it('ignores role claims sent by the client', async () => {
      h.as(HOST);
      const response = await h.admin.approve(json('POST', { expectedVersion: 1, role: 'ADMIN', isAdmin: true }), at());
      expect(response.status).toBe(403);
    });

    it('forbids reviewing your own KYC', async () => {
      const adminHost = h.hosts.seedProfile({ userId: h.adminUser.id, bio: 'Admin is also a host.', verificationStatus: 'PENDING' });
      h.as(ADMIN);
      const own = await h.kyc.transaction(async (tx) => {
        const app = await tx.ensureApplication(adminHost.id);
        return tx.updateApplication(app.id, { status: 'PENDING', version: 1 });
      });
      const response = await approve({ expectedVersion: 1 }, own.id);
      expect(response.status).toBe(403);
      expect((await h.body(response)).error?.code).toBe('KYC_SELF_REVIEW_FORBIDDEN');
      expect(h.kyc.applications().find((a) => a.id === own.id)?.status).toBe('PENDING');
      const detail = (await h.body(await h.admin.getOne(json('GET'), at(own.id)))).data;
      expect(detail.canDecide).toBe(false);
    });
  });

  describe('GET /api/admin/kyc', () => {
    it('lists applications awaiting review with limited metadata', async () => {
      h.as(OTHER_HOST);
      await h.addDocument('IDENTITY_DOCUMENT_FRONT'); // draft: not awaiting review
      h.as(ADMIN);
      const response = await h.admin.list(json('GET'));
      expect(response.status).toBe(200);
      const { data } = await h.body(response);
      expect(data).toEqual({
        items: [
          {
            id: applicationId,
            hostProfileId: h.hostA.hostId,
            displayName: 'Asha Rao',
            status: 'PENDING',
            version: 1,
            submissionCount: 1,
            submittedAt: '2026-11-22T10:00:00.000Z',
            reviewedAt: null,
            reviewedBy: null,
            decisionReason: null,
            requestedDocumentTypes: [],
            documentCount: 2,
          },
        ],
        page: 1,
        pageSize: 20,
        total: 1,
        totalPages: 1,
      });
      expect(JSON.stringify(data)).not.toMatch(/http|storageKey|\.pdf|\.jpg/);
    });

    it('filters by status, searches by name, sorts and paginates', async () => {
      h.as(OTHER_HOST);
      h.state.now = new Date('2026-11-22T11:00:00.000Z');
      await h.submitComplete();
      h.as(ADMIN);
      const list = async (query: string) => (await h.body(await h.admin.list(new Request(`https://app.test/api/admin/kyc?${query}`)))).data;

      expect((await list('sort=-submittedAt')).items.map((i: { displayName: string }) => i.displayName)).toEqual(['Bina Shah', 'Asha Rao']);
      expect((await list('q=bina')).items.map((i: { displayName: string }) => i.displayName)).toEqual(['Bina Shah']);
      expect((await list(`q=${applicationId}`)).items).toHaveLength(1);
      expect((await list('q=nobody')).items).toEqual([]);
      const page2 = await list('pageSize=1&page=2');
      expect(page2).toMatchObject({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
      expect(page2.items[0].displayName).toBe('Bina Shah');
      expect((await list('status=APPROVED')).total).toBe(0);
      expect((await list('status=ALL')).total).toBe(2);
    });

    it.each(['status=OPEN', 'pageSize=500', 'page=0', 'sort=name', 'admin=true'])('rejects an invalid query: %s', async (query) => {
      const response = await h.admin.list(new Request(`https://app.test/api/admin/kyc?${query}`));
      expect(response.status).toBe(422);
    });
  });

  describe('GET /api/admin/kyc/:applicationId', () => {
    it('returns review details with short-lived document links and records the access', async () => {
      const response = await h.admin.getOne(json('GET'), at());
      expect(response.status).toBe(200);
      const { data } = await h.body(response);
      expect(data.application).toMatchObject({ id: applicationId, status: 'PENDING', version: 1 });
      expect(data.host).toEqual({
        hostProfileId: h.hostA.hostId,
        userId: h.hostA.user.id,
        displayName: 'Asha Rao',
        dateOfBirth: '1994-03-02',
        accountStatus: 'PENDING',
        hostApplicationStatus: 'PENDING',
      });
      expect(data.canDecide).toBe(true);
      expect(data.documents).toHaveLength(2);
      for (const document of data.documents) {
        expect(document.downloadUrl).toMatch(/^https:\/\/storage\.test\/object\/sign\/.*expires=300$/);
        expect(document.downloadUrlExpiresAt).toBe('2026-11-22T10:05:00.000Z');
      }
      expect(data.history.map((e: { action: string }) => e.action)).toEqual([
        'UPLOAD_URL_ISSUED',
        'DOCUMENT_ADDED',
        'DOCUMENT_SCAN_CLEAN',
        'UPLOAD_URL_ISSUED',
        'DOCUMENT_ADDED',
        'DOCUMENT_SCAN_CLEAN',
        'SUBMITTED',
        'DOCUMENTS_ACCESSED',
      ]);
      expect(h.kyc.audit().at(-1)).toMatchObject({ action: 'DOCUMENTS_ACCESSED', actorUserId: h.adminUser.id, actorRole: 'ADMIN' });
    });

    it('returns 404 for an unknown or malformed id', async () => {
      expect((await h.admin.getOne(json('GET'), at('doesnotexist'))).status).toBe(404);
      expect((await h.admin.getOne(json('GET'), at('../etc'))).status).toBe(404);
    });

    it('returns 503 when signed links cannot be created', async () => {
      h.storage.failNext('createDownloadUrl');
      const response = await h.admin.getOne(json('GET'), at());
      expect(response.status).toBe(503);
      expect((await h.body(response)).error?.code).toBe('UPSTREAM_UNAVAILABLE');
    });
  });

  describe('decisions', () => {
    it('approves without approving the host or activating monetization', async () => {
      const profileBefore = h.hosts.profileOf(h.hostA.user.id);
      const response = await approve({ expectedVersion: 1, note: 'Documents match the account details.' });
      expect(response.status).toBe(200);
      expect((await h.body(response)).data).toMatchObject({
        status: 'APPROVED',
        version: 2,
        reviewedAt: '2026-11-22T10:00:00.000Z',
        reviewedBy: h.adminUser.id,
        decisionReason: null,
      });
      expect(h.kyc.documents().every((d) => d.status === 'APPROVED' && d.reviewedBy === h.adminUser.id)).toBe(true);
      expect(decisions()).toEqual([
        expect.objectContaining({
          action: 'APPROVED',
          actorUserId: h.adminUser.id,
          actorRole: 'ADMIN',
          reason: 'Documents match the account details.',
          metadata: { fromStatus: 'PENDING', toStatus: 'APPROVED', version: 2, submission: 1 },
        }),
      ]);
      // Host application approval, presence and monetization are untouched.
      expect(h.hosts.profileOf(h.hostA.user.id)).toEqual(profileBefore);
      expect(profileBefore).toMatchObject({ verificationStatus: 'PENDING', isApproved: false });
      const monetization = await h.hosts.transaction((tx) => tx.findMonetizationStatus(h.hostA.hostId));
      expect(monetization).toBeNull();

      h.as(HOST);
      expect((await h.body(await h.host.getMe())).data).toMatchObject({ status: 'APPROVED', actionRequired: false, nextAction: 'NONE' });
    });

    it('rejects with a reason the host can see, and the host cannot resubmit', async () => {
      const response = await reject();
      expect(response.status).toBe(200);
      expect(application()).toMatchObject({ status: 'REJECTED', decisionReason: REASON, reviewedBy: h.adminUser.id });
      expect(decisions()).toEqual([expect.objectContaining({ action: 'REJECTED', reason: REASON })]);

      h.as(HOST);
      expect((await h.body(await h.host.getMe())).data).toMatchObject({ status: 'REJECTED', rejectionReason: REASON, nextAction: 'NONE' });
      expect((await h.host.submit()).status).toBe(409);
    });

    it.each([
      ['no reason', { expectedVersion: 1 }],
      ['a short reason', { expectedVersion: 1, reason: 'bad' }],
      ['a meaningless reason', { expectedVersion: 1, reason: '.......... 1234567890' }],
      ['no version', { reason: REASON }],
      ['extra fields', { expectedVersion: 1, reason: REASON, status: 'APPROVED' }],
    ])('requires a meaningful rejection: %s', async (_label, body) => {
      const response = await reject(body);
      expect(response.status).toBe(422);
      expect(application().status).toBe('PENDING');
      expect(decisions()).toHaveLength(0);
    });

    it('requests resubmission of named documents and accepts the corrected submission', async () => {
      const response = await requestResubmission();
      expect(response.status).toBe(200);
      expect(application()).toMatchObject({
        status: 'RESUBMISSION_REQUIRED',
        decisionReason: REASON,
        requestedDocumentTypes: ['SELFIE_WITH_DOCUMENT'],
        version: 2,
      });
      const oldSelfie = h.kyc.documents().find((d) => d.documentType === 'SELFIE_WITH_DOCUMENT')!;
      expect(oldSelfie.status).toBe('RESUBMISSION_REQUIRED');
      expect(h.kyc.documents().find((d) => d.documentType === 'IDENTITY_DOCUMENT_FRONT')?.status).toBe('PENDING');

      h.as(HOST);
      const me = (await h.body(await h.host.getMe())).data;
      expect(me).toMatchObject({
        status: 'RESUBMISSION_REQUIRED',
        resubmissionReason: REASON,
        requestedDocumentTypes: ['SELFIE_WITH_DOCUMENT'],
        missingDocumentTypes: ['SELFIE_WITH_DOCUMENT'],
        nextAction: 'REPLACE_DOCUMENTS',
        actionRequired: true,
      });
      expect((await h.host.submit()).status).toBe(422); // nothing replaced yet

      // Only the requested document may change.
      const notRequested = await h.host.uploadUrl(
        json('POST', { documentType: 'IDENTITY_DOCUMENT_FRONT', mimeType: 'application/pdf', sizeBytes: 5000, fileName: 'id.pdf' }),
      );
      expect(notRequested.status).toBe(409);
      const deleteSubmitted = await h.host.deleteDocument(json('DELETE'), params('documentId', oldSelfie.id));
      expect(deleteSubmitted.status).toBe(409);

      const replacement = await h.addDocument('SELFIE_WITH_DOCUMENT', 'png');
      expect(replacement.response.status).toBe(201);
      const superseded = h.kyc.documents().find((d) => d.id === oldSelfie.id)!;
      expect(superseded.supersededAt).toEqual(h.state.now);
      expect(h.storage.objects.has(superseded.storageKey)).toBe(true); // kept for the audit trail

      const resubmitted = await h.host.submit();
      expect(resubmitted.status).toBe(200);
      expect((await h.body(resubmitted)).data).toMatchObject({ status: 'PENDING', submissionCount: 2, resubmissionReason: null });
      expect(h.kyc.audit().map((e) => e.action)).toContain('RESUBMITTED');

      h.as(ADMIN);
      const detail = await h.adminView(applicationId);
      expect(detail.application).toMatchObject({ status: 'PENDING', version: 3, submissionCount: 2 });
      const old = detail.documents.find((d: { id: string }) => d.id === oldSelfie.id);
      expect(old).toMatchObject({ supersededAt: expect.any(String), status: 'RESUBMISSION_REQUIRED', downloadUrl: null });
      expect(detail.documents.filter((d: { downloadUrl: string | null }) => d.downloadUrl !== null)).toHaveLength(2);
      expect((await approve({ expectedVersion: 3 })).status).toBe(200);
    });

    it('asks for every current document when none are named', async () => {
      expect((await requestResubmission({ expectedVersion: 1, reason: REASON })).status).toBe(200);
      expect(application().requestedDocumentTypes).toEqual(['IDENTITY_DOCUMENT_FRONT', 'SELFIE_WITH_DOCUMENT']);
    });

    it.each([
      ['approve twice', () => approve(), () => approve({ expectedVersion: 2 })],
      ['approve then reject', () => approve(), () => reject({ expectedVersion: 2, reason: REASON })],
      ['reject then approve', () => reject(), () => approve({ expectedVersion: 2 })],
      ['stale version', async () => new Response(null, { status: 200 }), () => approve({ expectedVersion: 0 })],
    ])('refuses a duplicate or conflicting decision: %s', async (_label, first, second) => {
      expect((await first()).status).toBe(200);
      const before = application();
      const response = await second();
      expect(response.status).toBe(409);
      expect((await h.body(response)).error?.code).toBe('KYC_DECISION_CONFLICT');
      expect(application()).toEqual(before);
    });

    it('lets exactly one of two concurrent decisions win', async () => {
      h.users.seed({ clerkUserId: 'user_clerk_admin2', name: 'Admin Two', role: 'ADMIN', status: 'ACTIVE' });
      const first = approve();
      h.as('user_clerk_admin2');
      const second = reject();
      const statuses = (await Promise.all([first, second])).map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409]);
      expect(decisions()).toHaveLength(1);
      expect(application().status).toBe(decisions()[0]!.metadata!.toStatus);
    });

    it('refuses decisions on applications that are not awaiting review', async () => {
      h.as(OTHER_HOST);
      await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      const draft = h.kyc.applicationOf(h.hostB.hostId)!;
      h.as(ADMIN);
      const response = await approve({ expectedVersion: 0 }, draft.id);
      expect(response.status).toBe(409);
      expect((await h.body(response)).error?.details).toMatchObject({ status: 'NOT_SUBMITTED' });
      expect((await approve({ expectedVersion: 1 }, 'missingapplication')).status).toBe(404);
    });

    it('returns 500 and records nothing when the transaction fails', async () => {
      h.kyc.failNextTransaction = new Error('connection reset');
      expect((await approve()).status).toBe(500);
      expect(application()).toMatchObject({ status: 'PENDING', version: 1 });
      expect(decisions()).toHaveLength(0);
      expect((await approve()).status).toBe(200);
    });

    describe('reopen (reversing a decision)', () => {
      const reopen = (body: unknown) => h.admin.reopen(json('POST', body), at());
      const REOPEN_REASON = 'New information about this identity document; reviewing again.';

      it('reverses an approval: documents await review again and a new decision is possible', async () => {
        expect((await approve()).status).toBe(200);
        const response = await reopen({ expectedVersion: 2, reason: REOPEN_REASON });
        expect(response.status).toBe(200);
        expect((await h.body(response)).data).toMatchObject({ status: 'PENDING', version: 3, reviewedAt: null, reviewedBy: null, decisionReason: null });
        expect(h.kyc.documents().every((d) => d.status === 'PENDING' && d.reviewedBy === null)).toBe(true);
        expect(h.kyc.audit().at(-1)).toMatchObject({
          action: 'REOPENED',
          actorUserId: h.adminUser.id,
          actorRole: 'ADMIN',
          reason: REOPEN_REASON,
          metadata: expect.objectContaining({ fromStatus: 'APPROVED', toStatus: 'PENDING' }),
        });
        h.as(HOST);
        expect((await h.body(await h.host.getMe())).data).toMatchObject({ status: 'PENDING', nextAction: 'WAIT_FOR_REVIEW' });
        h.as(ADMIN);
        expect((await reject({ expectedVersion: 3, reason: REASON })).status).toBe(200);
      });

      it('reverses a rejection', async () => {
        expect((await reject()).status).toBe(200);
        expect((await reopen({ expectedVersion: 2, reason: REOPEN_REASON })).status).toBe(200);
        expect((await approve({ expectedVersion: 3 })).status).toBe(200);
        expect(application().status).toBe('APPROVED');
      });

      it('only reopens approved or rejected applications', async () => {
        const pending = await reopen({ expectedVersion: 1, reason: REOPEN_REASON });
        expect((await h.body(pending)).error).toMatchObject({ code: 'KYC_DECISION_CONFLICT', details: { status: 'PENDING' } });
        await requestResubmission();
        const correcting = await reopen({ expectedVersion: 2, reason: REOPEN_REASON });
        expect((await h.body(correcting)).error?.details).toMatchObject({ status: 'RESUBMISSION_REQUIRED' });
      });

      it('requires a reason and the current version, and forbids self-review and non-admins', async () => {
        await approve();
        expect((await reopen({ expectedVersion: 2 })).status).toBe(422);
        expect((await reopen({ expectedVersion: 1, reason: REOPEN_REASON })).status).toBe(409);
        h.as(HOST);
        expect((await h.body(await reopen({ expectedVersion: 2, reason: REOPEN_REASON }))).error?.code).toBe('ADMIN_REQUIRED');
        h.users.patch(h.hostA.user.id, { role: 'ADMIN', status: 'ACTIVE' });
        expect((await h.body(await reopen({ expectedVersion: 2, reason: REOPEN_REASON }))).error?.code).toBe('KYC_SELF_REVIEW_FORBIDDEN');
        expect(application().status).toBe('APPROVED');
      });
    });

    it('re-checks admin rights inside the decision transaction', async () => {
      // The role is revoked after the request's first admin check but before the decision commits.
      const rows = (h.users as unknown as { rows: Map<string, { role: string }> }).rows;
      const original = h.kyc.transaction.bind(h.kyc);
      h.kyc.transaction = ((fn) => {
        rows.get(h.adminUser.id)!.role = 'CUSTOMER';
        return original(fn);
      }) as typeof h.kyc.transaction;
      const response = await approve();
      expect(response.status).toBe(403);
      expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
      expect(application().status).toBe('PENDING');
      expect(decisions()).toHaveLength(0);
    });
  });
});
