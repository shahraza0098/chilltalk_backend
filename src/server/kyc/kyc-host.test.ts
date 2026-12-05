import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_KYC_DOCUMENT_BYTES } from './kyc-documents';
import { UPLOAD_URLS_PER_HOUR } from './kyc-host';
import { files } from './testing/fake-kyc-storage';
import { createKycHarness, HOST, json, OTHER_HOST, params, PLAIN_USER, type KycHarness } from './testing/kyc-harness';

describe('host KYC', () => {
  let h: KycHarness;

  beforeEach(() => {
    h = createKycHarness();
  });

  const audit = (action: string) => h.kyc.audit().filter((e) => e.action === action);

  describe('POST /api/hosts/kyc/upload-url', () => {
    const request = (body: Record<string, unknown> = {}) =>
      json('POST', { documentType: 'IDENTITY_DOCUMENT_FRONT', mimeType: 'application/pdf', sizeBytes: 200_000, fileName: 'aadhaar.pdf', ...body });

    it("issues a signed upload URL for a fresh path in the host's own prefix", async () => {
      const response = await h.host.uploadUrl(request());
      expect(response.status).toBe(201);
      const { data } = await h.body(response);
      expect(data).toMatchObject({
        documentType: 'IDENTITY_DOCUMENT_FRONT',
        method: 'PUT',
        headers: { 'content-type': 'application/pdf', 'x-upsert': 'false' },
        maxBytes: MAX_KYC_DOCUMENT_BYTES,
        expiresInSeconds: 7200,
        token: 'upload-token',
      });
      expect(data.storagePath).toMatch(new RegExp(`^${h.hostA.hostId}/IDENTITY_DOCUMENT_FRONT/[0-9a-f-]{36}\\.pdf$`));
      expect(data.storagePath).not.toContain('aadhaar');
      expect(data.uploadUrl).toContain(data.storagePath);

      const second = (await h.body(await h.host.uploadUrl(request()))).data;
      expect(second.storagePath).not.toBe(data.storagePath);
    });

    it('does not create documents or submit the application', async () => {
      await h.host.uploadUrl(request());
      expect(h.kyc.documents()).toHaveLength(0);
      expect(h.kyc.applicationOf(h.hostA.hostId)).toMatchObject({ status: 'NOT_SUBMITTED', submittedAt: null });
      expect(audit('UPLOAD_URL_ISSUED')).toEqual([
        expect.objectContaining({ actorUserId: h.hostA.user.id, actorRole: 'HOST', metadata: { documentType: 'IDENTITY_DOCUMENT_FRONT', mimeType: 'application/pdf' } }),
      ]);
    });

    it('rejects unauthenticated callers', async () => {
      h.as(null);
      expect((await h.host.uploadUrl(request())).status).toBe(401);
      expect(h.storage.issuedUploads).toHaveLength(0);
    });

    it('rejects a user without a host profile', async () => {
      h.as(PLAIN_USER);
      const response = await h.host.uploadUrl(request());
      expect(response.status).toBe(404);
      expect((await h.body(response)).error?.code).toBe('HOST_PROFILE_NOT_FOUND');
      expect(h.storage.issuedUploads).toHaveLength(0);
    });

    it.each([
      ['NOT_SUBMITTED', 403, 'HOST_APPLICATION_REQUIRED'],
      ['REJECTED', 409, 'HOST_APPLICATION_REJECTED'],
    ] as const)('rejects a host whose application is %s', async (status, httpStatus, code) => {
      h.seedHost('user_clerk_x', 'X Host', status);
      h.as('user_clerk_x');
      const response = await h.host.uploadUrl(request());
      expect(response.status).toBe(httpStatus);
      expect((await h.body(response)).error?.code).toBe(code);
    });

    it.each([
      ['unknown document type', { documentType: 'PASSPORT_NUMBER' }],
      ['unsupported MIME type', { mimeType: 'image/gif', fileName: 'scan.gif' }],
      ['PDF for a selfie', { documentType: 'SELFIE_WITH_DOCUMENT' }],
      ['oversized file', { sizeBytes: MAX_KYC_DOCUMENT_BYTES + 1 }],
      ['empty file', { sizeBytes: 0 }],
      ['extension that does not match the type', { fileName: 'scan.exe' }],
      ['path in the file name', { fileName: '../../etc/passwd.pdf' }],
      ['extra field', { hostId: 'someone-else' }],
      ['client-chosen storage path', { storagePath: 'other/IDENTITY_DOCUMENT_FRONT/x.pdf' }],
    ])('rejects %s', async (_label, override) => {
      const response = await h.host.uploadUrl(request(override));
      expect(response.status).toBe(422);
      expect((await h.body(response)).error?.code).toBe('VALIDATION_FAILED');
      expect(h.storage.issuedUploads).toHaveLength(0);
    });

    it('rate-limits upload URL requests per host', async () => {
      for (let i = 0; i < UPLOAD_URLS_PER_HOUR; i++) expect((await h.host.uploadUrl(request())).status).toBe(201);
      const limited = await h.host.uploadUrl(request());
      expect(limited.status).toBe(429);
      expect((await h.body(limited)).error).toMatchObject({ code: 'RATE_LIMITED', details: { retryAfterSeconds: 3600 } });
      h.state.now = new Date(h.state.now.getTime() + 2 * 60 * 60 * 1000);
      expect((await h.host.uploadUrl(request())).status).toBe(201);
    });

    it('returns 503 when storage is unavailable and records nothing', async () => {
      h.storage.failNext('createUploadUrl');
      const response = await h.host.uploadUrl(request());
      expect(response.status).toBe(503);
      expect((await h.body(response)).error?.code).toBe('UPSTREAM_UNAVAILABLE');
      expect(audit('UPLOAD_URL_ISSUED')).toHaveLength(0);
    });
  });

  describe('POST /api/hosts/kyc/documents/confirm', () => {
    const confirm = (storagePath: string) => h.host.confirm(json('POST', { storagePath }));

    it('records a verified document from the stored bytes', async () => {
      const storagePath = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf', files.pdf(5000));
      const response = await confirm(storagePath);
      expect(response.status).toBe(201);
      const { data } = await h.body(response);
      expect(data).toMatchObject({ documentType: 'IDENTITY_DOCUMENT_FRONT', status: 'NOT_SUBMITTED', mimeType: 'application/pdf', sizeBytes: 5000, submittedAt: null });
      expect(JSON.stringify(data)).not.toContain(storagePath);
      expect(h.kyc.documents()).toEqual([
        expect.objectContaining({ hostId: h.hostA.hostId, storageKey: storagePath, documentHash: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      ]);
      expect(audit('DOCUMENT_ADDED')).toHaveLength(1);
    });

    it('is idempotent for the same upload', async () => {
      const storagePath = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      const first = (await h.body(await confirm(storagePath))).data;
      const again = await confirm(storagePath);
      expect(again.status).toBe(200);
      expect((await h.body(again)).data.id).toBe(first.id);
      expect(h.kyc.documents()).toHaveLength(1);
      expect(audit('DOCUMENT_ADDED')).toHaveLength(1);
    });

    it("cannot confirm another host's upload, and leaves that object alone", async () => {
      await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf'); // the caller has an application of their own
      h.as(OTHER_HOST);
      const theirs = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      h.as(HOST);
      const response = await confirm(theirs);
      expect(response.status).toBe(404);
      expect((await h.body(response)).error?.code).toBe('KYC_UPLOAD_NOT_FOUND');
      expect(h.kyc.documents()).toHaveLength(0);
      expect(h.storage.objects.has(theirs)).toBe(true);
      expect(h.storage.removed).toHaveLength(0);
    });

    it.each([
      ['path traversal', (hostId: string) => `${hostId}/../other/IDENTITY_DOCUMENT_FRONT/x.pdf`],
      ['made-up name', (hostId: string) => `${hostId}/IDENTITY_DOCUMENT_FRONT/my-passport.pdf`],
      ['wrong extension for the type', (hostId: string) => `${hostId}/SELFIE_WITH_DOCUMENT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf`],
      ['absolute URL', () => 'https://evil.test/IDENTITY_DOCUMENT_FRONT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf'],
    ])('rejects a forged path: %s', async (_label, path) => {
      await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      const response = await confirm(path(h.hostA.hostId));
      expect(response.status).toBe(404);
      expect(h.kyc.documents()).toHaveLength(0);
    });

    it('returns 404 when nothing was uploaded to the issued path', async () => {
      const storagePath = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      h.storage.objects.delete(storagePath);
      const response = await confirm(storagePath);
      expect(response.status).toBe(404);
      expect((await h.body(response)).error?.code).toBe('KYC_UPLOAD_NOT_FOUND');
    });

    it.each([
      ['an executable labelled as PDF', 'IDENTITY_DOCUMENT_FRONT', 'pdf', files.executable(), 'UNSUPPORTED_FORMAT'],
      ['a PNG labelled as JPEG', 'SELFIE_WITH_DOCUMENT', 'jpeg', files.png(), 'FORMAT_MISMATCH'],
      ['a PDF with JavaScript', 'IDENTITY_DOCUMENT_FRONT', 'pdf', files.pdf(4096, '2 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj'), 'ACTIVE_CONTENT'],
      ['an encrypted PDF', 'IDENTITY_DOCUMENT_FRONT', 'pdf', files.pdf(4096, '/Encrypt 5 0 R'), 'ACTIVE_CONTENT'],
      ['a truncated PDF', 'IDENTITY_DOCUMENT_FRONT', 'pdf', files.pdf(4096).slice(0, 3000), 'MALFORMED'],
      ['a tiny file', 'IDENTITY_DOCUMENT_FRONT', 'pdf', files.pdf(4096).slice(0, 100), 'TOO_SMALL'],
      ['a file over the size limit', 'IDENTITY_DOCUMENT_FRONT', 'pdf', files.pdf(MAX_KYC_DOCUMENT_BYTES + 10), 'TOO_LARGE'],
    ] as const)('rejects %s and deletes the object', async (_label, type, kind, bytes, reason) => {
      const storagePath = await h.upload(type, kind, files[kind]());
      h.storage.put(storagePath, bytes); // what the client actually uploaded
      const response = await confirm(storagePath);
      expect(response.status).toBe(422);
      expect((await h.body(response)).error).toMatchObject({ code: 'KYC_INVALID_DOCUMENT', details: { reason } });
      expect(h.kyc.documents()).toHaveLength(0);
      expect(h.storage.objects.has(storagePath)).toBe(false);
    });

    it.each(['stat', 'read'] as const)('returns 503 and records nothing when storage fails during %s', async (operation) => {
      const storagePath = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      h.storage.failNext(operation);
      const response = await confirm(storagePath);
      expect(response.status).toBe(503);
      expect(h.kyc.documents()).toHaveLength(0);
      expect(h.storage.objects.has(storagePath)).toBe(true);
      expect((await confirm(storagePath)).status).toBe(201);
    });

    it('replaces an unsubmitted document of the same type and deletes the old object', async () => {
      const first = await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      const second = await h.addDocument('IDENTITY_DOCUMENT_FRONT', 'png');
      expect(second.response.status).toBe(201);
      expect(h.kyc.documents().map((d) => d.storageKey)).toEqual([second.storagePath]);
      expect(h.storage.objects.has(first.storagePath)).toBe(false);
      expect(audit('DOCUMENT_REPLACED')).toEqual([
        expect.objectContaining({ documentId: second.data.id, metadata: expect.objectContaining({ replacedDocumentIds: [first.data.id] }) }),
      ]);
    });

    it('keeps the database consistent when the old object cannot be removed', async () => {
      const first = await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      h.storage.failNext('remove');
      const second = await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      expect(second.response.status).toBe(201);
      expect(h.kyc.documents().map((d) => d.storageKey)).toEqual([second.storagePath]);
      expect(h.storage.objects.has(first.storagePath)).toBe(true); // orphan, unreferenced
    });

    it('returns 500 and records nothing on a database failure', async () => {
      const storagePath = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      h.kyc.failNextTransaction = new Error('connection reset');
      expect((await confirm(storagePath)).status).toBe(500);
      expect(h.kyc.documents()).toHaveLength(0);
    });
  });

  describe('DELETE /api/hosts/kyc/documents/:documentId', () => {
    const remove = (id: string) => h.host.deleteDocument(json('DELETE'), params('documentId', id));

    it('deletes an unsubmitted document and its object', async () => {
      const added = await h.addDocument('ADDRESS_PROOF');
      const response = await remove(added.data.id);
      expect(response.status).toBe(200);
      expect(h.kyc.documents()).toHaveLength(0);
      expect(h.storage.objects.has(added.storagePath)).toBe(false);
      expect(audit('DOCUMENT_DELETED')).toHaveLength(1);
    });

    it("cannot delete another host's document", async () => {
      h.as(OTHER_HOST);
      const theirs = await h.addDocument('ADDRESS_PROOF');
      h.as(HOST);
      const response = await remove(theirs.data.id);
      expect(response.status).toBe(404);
      expect(h.kyc.documents()).toHaveLength(1);
      expect(h.storage.objects.has(theirs.storagePath)).toBe(true);
    });

    it('cannot delete documents after submission', async () => {
      await h.submitComplete();
      const [document] = h.kyc.documents();
      const response = await remove(document!.id);
      expect(response.status).toBe(409);
      expect((await h.body(response)).error).toMatchObject({ code: 'KYC_NOT_EDITABLE', details: { status: 'PENDING' } });
      expect(h.kyc.documents()).toHaveLength(2);
    });
  });

  describe('POST /api/hosts/kyc/submit', () => {
    it('refuses an incomplete submission and lists what is missing', async () => {
      await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      const response = await h.host.submit();
      expect(response.status).toBe(422);
      expect((await h.body(response)).error).toMatchObject({
        code: 'KYC_INCOMPLETE',
        details: { missingDocumentTypes: ['SELFIE_WITH_DOCUMENT'] },
      });
      expect(h.kyc.applicationOf(h.hostA.hostId)?.status).toBe('NOT_SUBMITTED');
    });

    it('submits a complete application as PENDING', async () => {
      const data = await h.submitComplete();
      expect(data).toMatchObject({
        status: 'PENDING',
        submissionCount: 1,
        submittedAt: '2026-11-22T10:00:00.000Z',
        actionRequired: false,
        nextAction: 'WAIT_FOR_REVIEW',
        missingDocumentTypes: [],
      });
      expect(data.documents.map((d: { status: string }) => d.status)).toEqual(['PENDING', 'PENDING']);
      expect(h.kyc.applicationOf(h.hostA.hostId)).toMatchObject({ status: 'PENDING', version: 1 });
      expect(audit('SUBMITTED')).toEqual([
        expect.objectContaining({ actorUserId: h.hostA.user.id, metadata: { submission: 1, documentTypes: ['IDENTITY_DOCUMENT_FRONT', 'SELFIE_WITH_DOCUMENT'] } }),
      ]);
    });

    it('prevents a duplicate pending submission', async () => {
      await h.submitComplete();
      const response = await h.host.submit();
      expect(response.status).toBe(409);
      expect((await h.body(response)).error?.code).toBe('KYC_ALREADY_SUBMITTED');
      expect(audit('SUBMITTED')).toHaveLength(1);
      expect(h.kyc.applicationOf(h.hostA.hostId)?.submissionCount).toBe(1);
    });

    it('creates one submission when two submits race', async () => {
      await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      await h.addDocument('SELFIE_WITH_DOCUMENT');
      const responses = await Promise.all([h.host.submit(), h.host.submit()]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(audit('SUBMITTED')).toHaveLength(1);
    });

    it('does not let pending documents be replaced or added', async () => {
      const unconfirmed = await h.upload('ADDRESS_PROOF', 'pdf'); // issued before submitting
      await h.submitComplete();
      const before = h.kyc.documents();

      const newUrl = await h.host.uploadUrl(
        json('POST', { documentType: 'IDENTITY_DOCUMENT_FRONT', mimeType: 'application/pdf', sizeBytes: 5000, fileName: 'new.pdf' }),
      );
      expect(newUrl.status).toBe(409);
      expect((await h.body(newUrl)).error?.code).toBe('KYC_NOT_EDITABLE');

      const late = await h.host.confirm(json('POST', { storagePath: unconfirmed }));
      expect(late.status).toBe(409);
      expect(h.kyc.documents()).toEqual(before);
    });

    it('returns 500 and changes nothing on a database failure', async () => {
      await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      await h.addDocument('SELFIE_WITH_DOCUMENT');
      h.kyc.failNextTransaction = new Error('connection reset');
      expect((await h.host.submit()).status).toBe(500);
      expect(h.kyc.applicationOf(h.hostA.hostId)?.status).toBe('NOT_SUBMITTED');
      expect(h.kyc.documents().every((d) => d.status === 'NOT_SUBMITTED')).toBe(true);
    });
  });

  describe('GET /api/hosts/kyc/me', () => {
    it('reports what to do before anything is uploaded', async () => {
      const response = await h.host.getMe();
      expect(response.status).toBe(200);
      expect((await h.body(response)).data).toEqual({
        applicationId: null,
        status: 'NOT_SUBMITTED',
        submissionCount: 0,
        submittedAt: null,
        reviewedAt: null,
        rejectionReason: null,
        resubmissionReason: null,
        requestedDocumentTypes: [],
        requiredDocumentTypes: ['IDENTITY_DOCUMENT_FRONT', 'SELFIE_WITH_DOCUMENT'],
        missingDocumentTypes: ['IDENTITY_DOCUMENT_FRONT', 'SELFIE_WITH_DOCUMENT'],
        documentsAwaitingScan: [],
        documentsFailingScan: [],
        actionRequired: true,
        nextAction: 'UPLOAD_DOCUMENTS',
        documents: [],
      });
    });

    it('asks for submission once the required documents are uploaded', async () => {
      await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      await h.addDocument('SELFIE_WITH_DOCUMENT');
      const { data } = await h.body(await h.host.getMe());
      expect(data).toMatchObject({ nextAction: 'SUBMIT', actionRequired: true, missingDocumentTypes: [] });
    });

    it('never exposes storage paths or URLs', async () => {
      const added = await h.addDocument('IDENTITY_DOCUMENT_FRONT');
      const text = await (await h.host.getMe()).text();
      expect(text).not.toContain(added.storagePath);
      expect(text).not.toContain('http');
      expect(text).not.toContain('storageKey');
      expect(text).not.toContain('documentHash');
    });

    it("shows only the caller's own KYC", async () => {
      await h.submitComplete();
      h.as(OTHER_HOST);
      const { data } = await h.body(await h.host.getMe());
      expect(data).toMatchObject({ applicationId: null, status: 'NOT_SUBMITTED', documents: [] });
    });

    it('rejects unauthenticated callers and users without a host profile', async () => {
      h.as(null);
      expect((await h.host.getMe()).status).toBe(401);
      h.as(PLAIN_USER);
      expect((await h.host.getMe()).status).toBe(404);
    });

    it('cannot reach admin endpoints', async () => {
      await h.submitComplete();
      const applicationId = h.kyc.applicationOf(h.hostA.hostId)!.id;
      const responses = [
        await h.admin.list(json('GET')),
        await h.admin.getOne(json('GET'), params('applicationId', applicationId)),
        await h.admin.approve(json('POST', { expectedVersion: 1 }), params('applicationId', applicationId)),
      ];
      for (const response of responses) {
        expect(response.status).toBe(403);
        expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
      }
      expect(h.storage.downloadUrlsIssued).toHaveLength(0);
      expect(h.kyc.applicationOf(h.hostA.hostId)?.status).toBe('PENDING');
    });

    it('never logs document details', async () => {
      const storagePath = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      h.storage.put(storagePath, files.pdf(4096, '2 0 obj << /JS (secret-id-1234) >> endobj'));
      await h.host.confirm(json('POST', { storagePath }));
      await h.submitComplete();
      const logged = [console.info, console.warn, console.error]
        .flatMap((fn) => (fn as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat())
        .join('\n');
      expect(logged).toContain('Rejected KYC upload');
      expect(logged).not.toContain('secret-id-1234');
      expect(logged).not.toContain(storagePath);
      expect(logged).not.toContain('Asha');
    });
  });
});
