import { beforeEach, describe, expect, it } from 'vitest';
import { EICAR_BYTES } from '@/server/security/testing/fake-malware-scanner';
import { MAX_KYC_DOCUMENT_BYTES } from './kyc-documents';
import { createScanSweepHandlers } from './kyc-scan-handlers';
import {
  MAX_SCAN_ATTEMPTS,
  PENDING_SCAN_GRACE_MS,
  retryDelayMs,
  runScanSweep,
  scanKycDocument,
  scanReport,
  STUCK_SCAN_AFTER_MS,
} from './kyc-scan';
import { files } from './testing/fake-kyc-storage';
import { ADMIN, createKycHarness, HOST, json, params, type KycHarness } from './testing/kyc-harness';

const SECRET = 's'.repeat(40);

describe('KYC malware scanning', () => {
  let h: KycHarness;

  beforeEach(() => {
    h = createKycHarness();
  });

  const doc = (id: string) => h.kyc.documents().find((d) => d.id === id)!;
  const events = (action: string) => h.kyc.audit().filter((e) => e.action === action);
  const advance = (ms: number) => (h.state.now = new Date(h.state.now.getTime() + ms));
  // EICAR as a PDF content stream: detected by real ClamAV (verified live) and by the fake.
  const infectedPdf = () => files.pdfWithStream(EICAR_BYTES);

  /** Upload + confirm a document whose bytes are `bytes`. */
  async function confirmWith(bytes: Uint8Array, type: 'IDENTITY_DOCUMENT_FRONT' | 'SELFIE_WITH_DOCUMENT' = 'IDENTITY_DOCUMENT_FRONT') {
    const path = await h.upload(type, type === 'SELFIE_WITH_DOCUMENT' ? 'jpeg' : 'pdf', bytes);
    const response = await h.host.confirm(json('POST', { storagePath: path }));
    return { response, path, ...(await h.body(response)) };
  }

  describe('during document confirmation', () => {
    it('marks a clean document CLEAN with engine and time, and records it', async () => {
      const { response, data } = await confirmWith(files.pdf());
      expect(response.status).toBe(201);
      expect(data.scanStatus).toBe('CLEAN');
      expect(doc(data.id)).toMatchObject({ scanStatus: 'CLEAN', scanAttempts: 1, scanEngine: 'ClamAV 1.4.3/27512', scannedAt: h.state.now, scanDetail: null });
      expect(events('DOCUMENT_SCAN_CLEAN')).toEqual([
        expect.objectContaining({ documentId: data.id, actorRole: 'SYSTEM', actorUserId: 'system:malware-scanner' }),
      ]);
      expect(h.scanner.scans).toBe(1);
    });

    it('detects the EICAR test signature, deletes the object and records a security event', async () => {
      const { response, data, path } = await confirmWith(infectedPdf());
      expect(response.status).toBe(201);
      expect(data.scanStatus).toBe('INFECTED');
      expect(doc(data.id)).toMatchObject({ scanStatus: 'INFECTED', scanDetail: 'Eicar-Test-Signature' });
      expect(h.storage.objects.has(path)).toBe(false);
      expect(events('DOCUMENT_INFECTED')).toEqual([
        expect.objectContaining({
          documentId: data.id,
          actorRole: 'SYSTEM',
          metadata: expect.objectContaining({ signature: 'Eicar-Test-Signature', documentType: 'IDENTITY_DOCUMENT_FRONT' }),
        }),
      ]);
    });

    it('keeps the INFECTED state even when the object cannot be deleted', async () => {
      h.storage.failNext('remove');
      const { data, path } = await confirmWith(infectedPdf());
      expect(doc(data.id).scanStatus).toBe('INFECTED');
      expect(h.storage.objects.has(path)).toBe(true); // private and never linked
    });

    it.each([
      ['unavailable', 'UNAVAILABLE'],
      ['timing out', 'TIMEOUT'],
      ['not configured', 'NOT_CONFIGURED'],
      ['answering garbage', 'PROTOCOL_ERROR'],
    ] as const)('fails closed when the scanner is %s', async (_label, code) => {
      h.scanner.failNext(code);
      const { response, data, path } = await confirmWith(files.pdf());
      expect(response.status).toBe(201);
      expect(data.scanStatus).toBe('SCAN_FAILED');
      expect(doc(data.id)).toMatchObject({ scanStatus: 'SCAN_FAILED', scanDetail: code, scanAttempts: 1 });
      expect(h.storage.objects.has(path)).toBe(true); // kept for a retry
      expect(events('DOCUMENT_SCAN_FAILED')).toEqual([
        expect.objectContaining({ documentId: data.id, metadata: expect.objectContaining({ failure: code, retryable: true }) }),
      ]);
    });

    it('never scans content that fails file validation', async () => {
      const path = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      h.storage.put(path, files.executable());
      expect((await h.host.confirm(json('POST', { storagePath: path }))).status).toBe(422);
      h.storage.put(await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf'), files.pdf(MAX_KYC_DOCUMENT_BYTES + 1));
      expect(h.scanner.scans).toBe(0);
      expect(h.kyc.documents()).toHaveLength(0);
    });

    it('leaves the document PENDING_SCAN for the sweep when scanning cannot even start', async () => {
      const path = await h.upload('IDENTITY_DOCUMENT_FRONT', 'pdf');
      // The document row commits, then the scan's claim transaction fails (e.g. the process dies).
      const original = h.kyc.transaction.bind(h.kyc);
      let calls = 0;
      h.kyc.transaction = ((fn) => (++calls === 3 ? Promise.reject(new Error('connection reset')) : original(fn))) as typeof h.kyc.transaction;
      const response = await h.host.confirm(json('POST', { storagePath: path }));
      h.kyc.transaction = original;
      expect(response.status).toBe(201);
      const { data } = await h.body(response);
      expect(data.scanStatus).toBe('PENDING_SCAN');

      expect((await runScanSweep(h.deps)).processed).toEqual([]); // within the grace period
      advance(PENDING_SCAN_GRACE_MS + 1000);
      expect((await runScanSweep(h.deps)).processed).toEqual([{ documentId: data.id, outcome: 'CLEAN' }]);
    });
  });

  describe('submission', () => {
    it('blocks submission until a failed scan is retried successfully', async () => {
      await h.addDocument('SELFIE_WITH_DOCUMENT');
      h.scanner.failNext('UNAVAILABLE');
      const { data } = await confirmWith(files.pdf());

      const me = (await h.body(await h.host.getMe())).data;
      expect(me).toMatchObject({ nextAction: 'WAIT_FOR_SCAN', actionRequired: false, documentsAwaitingScan: ['IDENTITY_DOCUMENT_FRONT'] });
      const blocked = await h.host.submit();
      expect(blocked.status).toBe(422);
      expect((await h.body(blocked)).error).toMatchObject({
        code: 'KYC_DOCUMENTS_NOT_CLEAN',
        details: { documentsAwaitingScan: ['IDENTITY_DOCUMENT_FRONT'], documentsFailingScan: [] },
      });

      expect((await runScanSweep(h.deps)).processed).toEqual([]); // backoff not elapsed
      advance(retryDelayMs(1));
      expect((await runScanSweep(h.deps)).processed).toEqual([{ documentId: data.id, outcome: 'CLEAN' }]);
      expect(doc(data.id)).toMatchObject({ scanStatus: 'CLEAN', scanAttempts: 2 });
      expect((await h.host.submit()).status).toBe(200);
    });

    it('refuses an infected document until it is replaced', async () => {
      await h.addDocument('SELFIE_WITH_DOCUMENT');
      const infected = await confirmWith(infectedPdf());
      const me = (await h.body(await h.host.getMe())).data;
      expect(me).toMatchObject({ nextAction: 'REPLACE_DOCUMENTS', actionRequired: true, documentsFailingScan: ['IDENTITY_DOCUMENT_FRONT'] });
      const blocked = await h.host.submit();
      expect(blocked.status).toBe(422);
      expect((await h.body(blocked)).error?.details).toMatchObject({ documentsFailingScan: ['IDENTITY_DOCUMENT_FRONT'] });

      await confirmWith(files.pdf());
      expect(h.kyc.documents().some((d) => d.id === infected.data.id)).toBe(false);
      expect(events('DOCUMENT_INFECTED')).toHaveLength(1); // evidence kept in the audit trail
      expect((await h.host.submit()).status).toBe(200);
    });
  });

  describe('retries and concurrency', () => {
    it('stops retrying after a bounded number of attempts', async () => {
      h.scanner.failure = 'UNAVAILABLE';
      const { data } = await confirmWith(files.pdf());
      for (let i = 0; i < 20; i++) {
        advance(60 * 60 * 1000);
        await runScanSweep(h.deps);
      }
      expect(h.scanner.scans).toBe(MAX_SCAN_ATTEMPTS);
      expect(doc(data.id)).toMatchObject({ scanStatus: 'SCAN_FAILED', scanAttempts: MAX_SCAN_ATTEMPTS });
      const report = await scanReport(h.deps);
      expect(report).toMatchObject({ permanentlyFailed: 1, awaitingRetry: 0, stuck: 0 });
      expect((await h.body(await h.host.getMe())).data.documentsFailingScan).toEqual(['IDENTITY_DOCUMENT_FRONT']);
    });

    it.each([
      ['a missing object', (path: string) => h.storage.objects.delete(path), 'OBJECT_MISSING'],
      ['a changed object', (path: string) => h.storage.put(path, files.pdf(9000)), 'INTEGRITY_MISMATCH'],
    ])('does not retry %s', async (_label, tamper, failure) => {
      h.scanner.failNext('UNAVAILABLE');
      const { data, path } = await confirmWith(files.pdf());
      tamper(path);
      advance(retryDelayMs(1));
      await runScanSweep(h.deps);
      expect(doc(data.id)).toMatchObject({ scanStatus: 'SCAN_FAILED', scanDetail: failure });
      advance(60 * 60 * 1000);
      expect((await runScanSweep(h.deps)).processed).toEqual([]);
      expect(h.scanner.scans).toBe(1);
    });

    it('retries when storage is unavailable during a retry', async () => {
      h.scanner.failNext('UNAVAILABLE');
      const { data } = await confirmWith(files.pdf());
      advance(retryDelayMs(1));
      h.storage.failNext('read');
      await runScanSweep(h.deps);
      expect(doc(data.id)).toMatchObject({ scanStatus: 'SCAN_FAILED', scanDetail: 'STORAGE_UNAVAILABLE', scanAttempts: 2 });
      advance(retryDelayMs(2));
      await runScanSweep(h.deps);
      expect(doc(data.id).scanStatus).toBe('CLEAN');
    });

    it('treats repeated scan jobs for a finished document as no-ops', async () => {
      const { data } = await confirmWith(files.pdf());
      expect(await scanKycDocument(h.deps, data.id)).toMatchObject({ outcome: 'ALREADY_FINAL' });
      expect(await scanKycDocument(h.deps, data.id)).toMatchObject({ outcome: 'ALREADY_FINAL' });
      expect(h.scanner.scans).toBe(1);
      expect(events('DOCUMENT_SCAN_CLEAN')).toHaveLength(1);
      expect(await scanKycDocument(h.deps, 'nosuchdocument')).toMatchObject({ outcome: 'NOT_ELIGIBLE' });
    });

    it('lets only one of two concurrent scans of a document run', async () => {
      h.scanner.failNext('UNAVAILABLE');
      const { data } = await confirmWith(files.pdf());
      advance(retryDelayMs(1));
      h.scanner.hold();
      const first = runScanSweep(h.deps);
      await h.scanner.waiting;
      expect(doc(data.id).scanStatus).toBe('SCANNING');
      expect(await scanKycDocument(h.deps, data.id)).toMatchObject({ outcome: 'IN_PROGRESS' });
      h.scanner.open();
      await first;
      expect(h.scanner.scans).toBe(2); // the original failure + the one retry
      expect(doc(data.id)).toMatchObject({ scanStatus: 'CLEAN', scanAttempts: 2 });
    });

    it('recovers a scan stuck after a worker crash, and the stale worker cannot overwrite it', async () => {
      h.scanner.failNext('UNAVAILABLE');
      const { data } = await confirmWith(files.pdf());
      advance(retryDelayMs(1));
      h.scanner.hold();
      const crashed = runScanSweep(h.deps); // this worker "hangs" mid-scan
      await h.scanner.waiting;

      advance(STUCK_SCAN_AFTER_MS);
      expect((await scanReport(h.deps)).stuck).toBe(1);
      const recovery = runScanSweep(h.deps); // reclaims the stuck document (attempt 3)
      await new Promise((resolve) => setTimeout(resolve, 10));
      h.scanner.open();
      const [stale, recovered] = await Promise.all([crashed, recovery]);

      expect(stale.processed).toEqual([{ documentId: data.id, outcome: 'IN_PROGRESS' }]);
      expect(recovered.processed).toEqual([{ documentId: data.id, outcome: 'CLEAN' }]);
      expect(doc(data.id)).toMatchObject({ scanStatus: 'CLEAN', scanAttempts: 3 });
      expect(events('DOCUMENT_SCAN_CLEAN')).toHaveLength(1);
      expect((await scanReport(h.deps)).stuck).toBe(0);
    });

    it('reports a database failure in the sweep without losing the document', async () => {
      h.scanner.failNext('UNAVAILABLE');
      const { data } = await confirmWith(files.pdf());
      advance(retryDelayMs(1));
      const original = h.kyc.transaction.bind(h.kyc);
      let calls = 0;
      h.kyc.transaction = ((fn) => (++calls === 2 ? Promise.reject(new Error('connection reset')) : original(fn))) as typeof h.kyc.transaction;
      const result = await runScanSweep(h.deps);
      h.kyc.transaction = original;
      expect(result.processed).toEqual([{ documentId: data.id, outcome: 'ERROR' }]);
      expect(doc(data.id)).toMatchObject({ scanStatus: 'SCAN_FAILED', scanAttempts: 1 });
      advance(retryDelayMs(1));
      await runScanSweep(h.deps);
      expect(doc(data.id).scanStatus).toBe('CLEAN');
    });
  });

  describe('admin review', () => {
    let applicationId: string;

    beforeEach(async () => {
      await h.submitComplete();
      applicationId = h.kyc.applicationOf(h.hostA.hostId)!.id;
      h.as(ADMIN);
    });

    /** Puts a submitted document into a non-CLEAN state (e.g. flagged by a later rescan). */
    async function setScanStatus(documentType: string, scanStatus: 'PENDING_SCAN' | 'SCANNING' | 'INFECTED' | 'SCAN_FAILED') {
      const target = h.kyc.documents().find((d) => d.documentType === documentType)!;
      await h.kyc.transaction((tx) => tx.updateDocument(target.id, { scanStatus, scanDetail: scanStatus === 'INFECTED' ? 'Eicar-Test-Signature' : null }));
      return target;
    }

    it.each(['PENDING_SCAN', 'SCANNING', 'INFECTED', 'SCAN_FAILED'] as const)(
      'withholds the link to a %s document and refuses approval',
      async (scanStatus) => {
        const target = await setScanStatus('IDENTITY_DOCUMENT_FRONT', scanStatus);
        const issuedBefore = h.storage.downloadUrlsIssued.length;
        const { data } = await h.body(await h.admin.getOne(json('GET'), params('applicationId', applicationId)));

        const withheld = data.documents.find((d: { id: string }) => d.id === target.id);
        expect(withheld).toMatchObject({ scanStatus, downloadUrl: null, downloadUrlExpiresAt: null });
        expect(h.storage.downloadUrlsIssued.slice(issuedBefore)).not.toContain(target.storageKey);
        expect(data.documents.filter((d: { downloadUrl: string | null }) => d.downloadUrl !== null)).toHaveLength(1);
        expect(data).toMatchObject({ canDecide: true, canApprove: false });
        expect(h.kyc.audit().at(-1)).toMatchObject({
          action: 'DOCUMENTS_ACCESSED',
          metadata: { documentCount: 2, linkedDocumentCount: 1, withheldDocumentCount: 1 },
        });

        const approve = await h.admin.approve(json('POST', { expectedVersion: 1 }), params('applicationId', applicationId));
        expect(approve.status).toBe(409);
        expect((await h.body(approve)).error?.details).toMatchObject({
          reason: 'DOCUMENTS_NOT_CLEAN',
          documents: [{ id: target.id, documentType: 'IDENTITY_DOCUMENT_FRONT', scanStatus }],
        });
        expect(h.kyc.applicationOf(h.hostA.hostId)?.status).toBe('PENDING');
      },
    );

    it('still lets an admin reject or request corrections', async () => {
      await setScanStatus('IDENTITY_DOCUMENT_FRONT', 'INFECTED');
      const response = await h.admin.requestResubmission(
        json('POST', { expectedVersion: 1, reason: 'Your ID upload was flagged; please upload it again.', documentTypes: ['IDENTITY_DOCUMENT_FRONT'] }),
        params('applicationId', applicationId),
      );
      expect(response.status).toBe(200);
    });

    it('approves only once every document is CLEAN, without the scanner deciding anything', async () => {
      const approve = await h.admin.approve(json('POST', { expectedVersion: 1 }), params('applicationId', applicationId));
      expect(approve.status).toBe(200);
      expect(h.kyc.audit().filter((e) => e.actorRole === 'SYSTEM').map((e) => e.action)).toEqual(['DOCUMENT_SCAN_CLEAN', 'DOCUMENT_SCAN_CLEAN']);
    });
  });

  describe('sweep endpoint', () => {
    const handlers = (secret: string | undefined) => createScanSweepHandlers({ ...h.deps, sweepSecret: () => secret });
    const call = (method: 'GET' | 'POST', token?: string, query = '') =>
      new Request(`https://app.test/api/internal/kyc/scan-sweep${query}`, {
        method,
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      });

    it('is disabled until a strong secret is configured', async () => {
      expect((await handlers(undefined).POST(call('POST', 'x'))).status).toBe(503);
      expect((await handlers('short').POST(call('POST', 'short'))).status).toBe(503);
    });

    it('rejects missing or wrong credentials, including signed-in users', async () => {
      h.as(HOST);
      expect((await handlers(SECRET).POST(call('POST'))).status).toBe(401);
      expect((await handlers(SECRET).POST(call('POST', 'x'.repeat(40)))).status).toBe(401);
      expect((await handlers(SECRET).GET(call('GET', SECRET.slice(0, -1)))).status).toBe(401);
    });

    it('reports scanner health and scan backlog', async () => {
      h.scanner.failNext('UNAVAILABLE');
      await confirmWith(files.pdf());
      const healthy = await handlers(SECRET).GET(call('GET', SECRET));
      expect(healthy.status).toBe(200);
      expect((await h.body(healthy)).data).toEqual({
        scanner: { healthy: true, engine: 'ClamAV 1.4.3/27512', error: null },
        report: { counts: { SCAN_FAILED: 1 }, stuck: 0, permanentlyFailed: 0, awaitingRetry: 1 },
      });
      h.scanner.failure = 'UNAVAILABLE';
      const unhealthy = await handlers(SECRET).GET(call('GET', SECRET));
      expect(unhealthy.status).toBe(503);
      expect((await h.body(unhealthy)).data.scanner).toEqual({ healthy: false, engine: null, error: 'UNAVAILABLE' });
    });

    it('runs a bounded sweep', async () => {
      h.scanner.failNext('UNAVAILABLE', 'UNAVAILABLE');
      await confirmWith(files.pdf());
      await confirmWith(files.jpeg(), 'SELFIE_WITH_DOCUMENT');
      advance(retryDelayMs(1));
      const response = await handlers(SECRET).POST(call('POST', SECRET, '?limit=1'));
      expect(response.status).toBe(200);
      const { data } = await h.body(response);
      expect(data.processed).toHaveLength(1);
      expect(data.report.awaitingRetry).toBe(1);
    });
  });
});
