/**
 * Live integration tests: real ClamAV (clamd on CLAMD_HOST:CLAMD_PORT) and the real private Supabase
 * bucket, driven through the real KYC handlers. Users, hosts and KYC rows live in in-memory stores
 * (the Prisma queries have their own database checks). Every object created is removed afterwards.
 *
 *   docker compose -f deploy/clamav/compose.yaml up -d
 *   pnpm test:live
 */
import 'dotenv/config';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import { ClamdScanner, MalwareScanError } from '@/server/security/malware-scanner';
import { EICAR_BYTES } from '@/server/security/testing/fake-malware-scanner';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { MAX_KYC_DOCUMENT_BYTES } from './kyc-documents';
import { createAdminKycHandlers, createHostKycHandlers } from './kyc-handlers';
import { supabaseKycStorage } from './kyc-storage';
import { files } from './testing/fake-kyc-storage';
import { InMemoryKycStore } from './testing/in-memory-kyc-store';

const host = process.env.CLAMD_HOST ?? '127.0.0.1';
const port = Number(process.env.CLAMD_PORT ?? 3310);
const scanner = new ClamdScanner({ host, port, timeoutMs: 30_000, maxBytes: MAX_KYC_DOCUMENT_BYTES });
const deflate = (bytes: Uint8Array) => new Uint8Array(deflateSync(bytes));

describe('ClamAV (live)', () => {
  it('is healthy and reports its engine and signature version', async () => {
    const { engine } = await scanner.health();
    expect(engine).toMatch(/^ClamAV \d+\.\d+\.\d+\/\d+$/);
  });

  it.each([
    ['the raw EICAR file', EICAR_BYTES],
    ['EICAR as a PDF stream', files.pdfWithStream(EICAR_BYTES)],
    ['EICAR in a compressed (FlateDecode) PDF stream', files.pdfWithStream(EICAR_BYTES, deflate)],
  ])('detects %s', async (_label, bytes) => {
    const verdict = await scanner.scan(bytes);
    expect(verdict).toMatchObject({ result: 'INFECTED', signature: expect.stringMatching(/Eicar/) });
  });

  it.each([
    ['PDF', files.pdf()],
    ['JPEG', files.jpeg()],
    ['PNG', files.png()],
  ])('passes a clean %s', async (_label, bytes) => {
    expect(await scanner.scan(bytes)).toMatchObject({ result: 'CLEAN' });
  });

  it('scans a maximum-size document within the timeout', async () => {
    const started = Date.now();
    expect(await scanner.scan(files.pdf(MAX_KYC_DOCUMENT_BYTES))).toMatchObject({ result: 'CLEAN' });
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  it('handles concurrent scans', async () => {
    const verdicts = await Promise.all(Array.from({ length: 5 }, (_, i) => scanner.scan(i % 2 ? files.pdf(50_000) : files.pdfWithStream(EICAR_BYTES))));
    expect(verdicts.map((v) => v.result)).toEqual(['INFECTED', 'CLEAN', 'INFECTED', 'CLEAN', 'INFECTED']);
  });

  it('fails closed on timeout and when unreachable', async () => {
    const code = (p: Promise<unknown>) => p.then(() => 'none', (e) => (e as MalwareScanError).code);
    expect(await code(new ClamdScanner({ host, port, timeoutMs: 1, maxBytes: MAX_KYC_DOCUMENT_BYTES }).scan(files.pdf(MAX_KYC_DOCUMENT_BYTES)))).toBe('TIMEOUT');
    expect(await code(new ClamdScanner({ host, port: port + 1, timeoutMs: 5000, maxBytes: MAX_KYC_DOCUMENT_BYTES }).scan(files.pdf()))).toBe('UNAVAILABLE');
  });
});

describe('KYC upload -> scan -> review (live storage + live ClamAV)', () => {
  const users = new InMemoryUserStore();
  const hosts = new InMemoryHostStore(users);
  const kyc = new InMemoryKycStore(users, hosts, () => new Date());
  const created: string[] = [];
  let signedInAs = 'user_live_host';
  const deps = {
    store: users,
    clerk: { getUser: vi.fn(async () => null), updateName: vi.fn() } as ClerkUserGateway,
    kyc,
    storage: supabaseKycStorage,
    scanner,
    requireClerkUserId: async () => {
      if (!signedInAs) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return signedInAs;
    },
    requireSession: async () => ({ userId: signedInAs, sessionId: 'sess_live' }),
    audit: new InMemoryAdminAuditStore(),
  };
  const hostHandlers = createHostKycHandlers(deps);
  const adminHandlers = createAdminKycHandlers(deps);
  const post = (body: unknown) => new Request('https://app.test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  beforeAll(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const owner = users.seed({ clerkUserId: 'user_live_host', name: 'Live Host', dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
    hosts.seedProfile({ userId: owner.id, bio: 'Live integration host.', verificationStatus: 'PENDING' });
    const second = users.seed({ clerkUserId: 'user_live_host2', name: 'Live Host Two', dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
    hosts.seedProfile({ userId: second.id, bio: 'Second live integration host.', verificationStatus: 'PENDING' });
    users.seed({ clerkUserId: 'user_live_admin', name: 'Live Admin', role: 'ADMIN', status: 'ACTIVE' });
  });

  afterAll(async () => {
    await supabaseKycStorage.remove(created);
  });

  /** The real client path: upload URL, PUT to Supabase, confirm. */
  async function uploadAndConfirm(documentType: string, mimeType: string, bytes: Uint8Array, extension: string, as = 'user_live_host') {
    signedInAs = as;
    const issued = await hostHandlers.uploadUrl(post({ documentType, mimeType, sizeBytes: bytes.byteLength, fileName: `scan.${extension}` }));
    expect(issued.status).toBe(201);
    const { data } = await issued.json();
    created.push(data.storagePath);
    const put = await fetch(data.uploadUrl, { method: 'PUT', headers: data.headers, body: Buffer.from(bytes) });
    expect(put.status).toBe(200);
    const confirmed = await hostHandlers.confirm(post({ storagePath: data.storagePath }));
    return { status: confirmed.status, storagePath: data.storagePath as string, document: (await confirmed.json()).data };
  }

  it('marks a clean upload CLEAN and lets it be submitted and reviewed', async () => {
    const front = await uploadAndConfirm('IDENTITY_DOCUMENT_FRONT', 'application/pdf', files.pdf(40_000), 'pdf');
    expect(front).toMatchObject({ status: 201, document: { scanStatus: 'CLEAN' } });
    const selfie = await uploadAndConfirm('SELFIE_WITH_DOCUMENT', 'image/jpeg', files.jpeg(40_000), 'jpg');
    expect(selfie.document.scanStatus).toBe('CLEAN');
    expect(kyc.documents().find((d) => d.id === front.document.id)?.scanEngine).toMatch(/^ClamAV /);

    expect((await hostHandlers.submit()).status).toBe(200);
    signedInAs = 'user_live_admin';
    const applicationId = kyc.applications()[0]!.id;
    const detail = await adminHandlers.getOne(new Request('https://app.test'), { params: Promise.resolve({ applicationId }) });
    const { data } = await detail.json();
    const link = data.documents.find((d: { id: string }) => d.id === front.document.id).downloadUrl;
    expect(link).toMatch(/^https:\/\//);
    const downloaded = await fetch(link);
    expect(downloaded.status).toBe(200);
    expect((await downloaded.arrayBuffer()).byteLength).toBe(40_000);
  });

  it('detects malware hidden in a compressed PDF stream, deletes the object and never links it', async () => {
    const bytes = files.pdfWithStream(EICAR_BYTES, deflate);
    const result = await uploadAndConfirm('ADDRESS_PROOF', 'application/pdf', bytes, 'pdf', 'user_live_host2');
    // Passed every file check, so only the scanner stops it.
    expect(result.status).toBe(201);
    expect(result.document.scanStatus).toBe('INFECTED');
    const stored = kyc.documents().find((d) => d.id === result.document.id)!;
    expect(stored.scanDetail).toMatch(/Eicar/);
    expect(await supabaseKycStorage.stat(result.storagePath)).toBeNull();
    expect(kyc.audit().filter((e) => e.action === 'DOCUMENT_INFECTED' && e.documentId === result.document.id)).toHaveLength(1);
  });
});
