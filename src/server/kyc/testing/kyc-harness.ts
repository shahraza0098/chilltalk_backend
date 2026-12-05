import { vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { HostVerificationStatus } from '@/server/hosts/host-store';
import { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { StoredUser } from '@/server/users/user-store';
import type { KycDocumentType } from '../kyc-documents';
import { createAdminKycHandlers, createHostKycHandlers } from '../kyc-handlers';
import { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import { FakeMalwareScanner } from '@/server/security/testing/fake-malware-scanner';
import { FakeKycStorage, files } from './fake-kyc-storage';
import { InMemoryKycStore } from './in-memory-kyc-store';

export const HOST = 'user_clerk_host';
export const OTHER_HOST = 'user_clerk_other_host';
export const PLAIN_USER = 'user_clerk_plain';
export const ADMIN = 'user_clerk_admin';

const MIME: Record<'pdf' | 'jpeg' | 'png', 'application/pdf' | 'image/jpeg' | 'image/png'> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
};
const EXT = { pdf: 'pdf', jpeg: 'jpg', png: 'png' } as const;

export function json(method: string, body?: unknown): Request {
  return new Request('https://app.test/api', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

export const params = <K extends string>(key: K, value: string) => ({ params: Promise.resolve({ [key]: value } as Record<K, string>) });

/** A fully wired KYC test environment: in-memory stores, fake storage, both handler sets. */
export function createKycHarness() {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const users = new InMemoryUserStore();
  const hosts = new InMemoryHostStore(users);
  const state = {
    signedInAs: HOST as string | null,
    now: new Date('2026-11-22T10:00:00.000Z'),
  };
  const kyc = new InMemoryKycStore(users, hosts, () => state.now);
  const storage = new FakeKycStorage();
  const scanner = new FakeMalwareScanner();
  const adminAudit = new InMemoryAdminAuditStore(() => state.now);
  const clerk: ClerkUserGateway = { getUser: vi.fn(async () => null), updateName: vi.fn() };
  const deps = {
    store: users,
    clerk,
    kyc,
    storage,
    scanner,
    now: () => state.now,
    requireClerkUserId: async () => {
      if (state.signedInAs === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return state.signedInAs;
    },
    requireSession: async () => {
      if (state.signedInAs === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return { userId: state.signedInAs, sessionId: 'sess_test' };
    },
    audit: adminAudit,
  };
  const host = createHostKycHandlers(deps);
  const admin = createAdminKycHandlers(deps);

  function seedHost(clerkUserId: string, name: string, applicationStatus: HostVerificationStatus = 'PENDING'): { user: StoredUser; hostId: string } {
    const user = users.seed({ clerkUserId, name, dateOfBirth: new Date('1994-03-02T00:00:00.000Z') });
    const profile = hosts.seedProfile({ userId: user.id, bio: 'Host bio for KYC tests.', verificationStatus: applicationStatus });
    return { user, hostId: profile.id };
  }

  const hostA = seedHost(HOST, 'Asha Rao');
  const hostB = seedHost(OTHER_HOST, 'Bina Shah');
  const plain = users.seed({ clerkUserId: PLAIN_USER, name: 'Plain User' });
  const adminUser = users.seed({ clerkUserId: ADMIN, name: 'Admin One', role: 'ADMIN', status: 'ACTIVE' });

  function as(clerkUserId: string | null) {
    state.signedInAs = clerkUserId;
  }

  async function body(response: Response) {
    // Test-only: response bodies are checked structurally with expect(), not through their types.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await response.json()) as { data?: any; error?: { code: string; message: string; details?: any } };
  }

  /** Requests an upload URL, uploads `bytes` to it, and returns the issued path (unconfirmed). */
  async function upload(documentType: KycDocumentType, kind: 'pdf' | 'jpeg' | 'png', bytes?: Uint8Array): Promise<string> {
    const content = bytes ?? files[kind]();
    const response = await host.uploadUrl(
      json('POST', { documentType, mimeType: MIME[kind], sizeBytes: content.byteLength, fileName: `scan.${EXT[kind]}` }),
    );
    const { data, error } = await body(response);
    if (response.status !== 201) throw new Error(`upload-url failed: ${response.status} ${error?.code}`);
    storage.put(data.storagePath, content);
    return data.storagePath as string;
  }

  /** Upload + confirm; returns the confirm response. */
  async function addDocument(documentType: KycDocumentType, kind: 'pdf' | 'jpeg' | 'png' = documentType === 'SELFIE_WITH_DOCUMENT' ? 'jpeg' : 'pdf') {
    const storagePath = await upload(documentType, kind);
    const response = await host.confirm(json('POST', { storagePath }));
    return { response, storagePath, ...(await body(response)) };
  }

  /** Adds the required documents and submits; returns the submit response body. */
  async function submitComplete() {
    await addDocument('IDENTITY_DOCUMENT_FRONT');
    await addDocument('SELFIE_WITH_DOCUMENT');
    const response = await host.submit();
    if (response.status !== 200) throw new Error(`submit failed: ${response.status}`);
    return (await body(response)).data;
  }

  async function adminView(applicationId: string) {
    const previous = state.signedInAs;
    as(ADMIN);
    const response = await admin.getOne(json('GET'), params('applicationId', applicationId));
    as(previous);
    return (await body(response)).data;
  }

  return {
    users,
    hosts,
    kyc,
    storage,
    scanner,
    adminAudit,
    state,
    deps,
    host,
    admin,
    hostA,
    hostB,
    plain,
    adminUser,
    seedHost,
    as,
    body,
    upload,
    addDocument,
    submitComplete,
    adminView,
  };
}

export type KycHarness = ReturnType<typeof createKycHarness>;
