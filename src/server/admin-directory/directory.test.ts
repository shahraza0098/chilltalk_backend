import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { ClerkSession } from '@/lib/auth';
import type { AdminAccessDeps } from '@/server/admin/admin-access';
import { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import type { HostFacts } from '@/server/discovery/discovery-rules';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { categoryOf, classifySearch, filterValues, maskEmail, maskPhone, type DirectoryDeps } from './directory';
import { createDirectoryHandlers } from './directory-handlers';
import type { AdminAuditRow, AuditFilter, DirectoryStore, DirectoryUser, KycAuditRow, UserListFilter } from './directory-store';

const T = new Date('2026-12-05T10:00:00Z');

function directoryUser(overrides: Partial<DirectoryUser> = {}): DirectoryUser {
  return {
    id: 'cust0000000000000000001',
    name: 'Test Customer',
    email: 'customer@example.com',
    phone: '+919876543210',
    dateOfBirth: new Date('1990-01-01'),
    ageVerifiedAt: null,
    role: 'CUSTOMER',
    status: 'ACTIVE',
    deletedAt: null,
    createdAt: T,
    hostProfile: null,
    ...overrides,
  };
}

class FakeDirectory implements DirectoryStore {
  users: DirectoryUser[] = [directoryUser()];
  adminAudit: AdminAuditRow[] = [];
  kycAudit: KycAuditRow[] = [];
  lastUserFilter: UserListFilter | null = null;
  lastAuditFilter: AuditFilter | null = null;
  lastAuditSource: 'admin' | 'kyc' | null = null;
  names = new Map<string, { name: string; role: 'CUSTOMER' | 'ADMIN' }>([
    ['admin00000000000000000001', { name: 'Ops Admin', role: 'ADMIN' }],
    ['host-user-1', { name: 'Private Host Name', role: 'CUSTOMER' }],
  ]);
  async listUsers(filter: UserListFilter) {
    this.lastUserFilter = filter;
    return { rows: this.users, total: this.users.length };
  }
  async findUser(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }
  async findHostSummary(userId: string) {
    const user = this.users.find((u) => u.id === userId);
    if (!user?.hostProfile) return null;
    return {
      hostId: user.hostProfile.id,
      verificationStatus: user.hostProfile.verificationStatus,
      isApproved: user.hostProfile.isApproved,
      applicationSubmittedAt: T,
      applicationReviewedAt: T,
      discoveryHiddenAt: null,
      totalRatings: 3,
      averageRating: '4.50',
      kyc: { id: 'kyc1', status: 'APPROVED' as const },
      monetization: { status: 'ACTIVE' as const },
    };
  }
  async listCalls(userId: string, hostId: string | null) {
    return {
      rows: [
        { id: 'call1', customerId: userId, hostId: 'otherhost', callType: 'AUDIO', status: 'ENDED', billingMode: 'PAID', requestedAt: T, durationSeconds: 125, totalChargedCoins: BigInt(30), endReason: 'HANGUP' },
        ...(hostId ? [{ id: 'call2', customerId: 'someone', hostId, callType: 'VIDEO', status: 'ENDED', billingMode: 'FREE_QUALIFICATION', requestedAt: T, durationSeconds: 60, totalChargedCoins: BigInt(0), endReason: null }] : []),
      ],
      asCustomer: 1,
      asHost: hostId ? 1 : 0,
    };
  }
  async listAdminAudit(filter: AuditFilter) {
    this.lastAuditSource = 'admin';
    this.lastAuditFilter = filter;
    return { rows: this.adminAudit, total: this.adminAudit.length };
  }
  async listKycAudit(filter: AuditFilter) {
    this.lastAuditSource = 'kyc';
    this.lastAuditFilter = filter;
    return { rows: this.kycAudit, total: this.kycAudit.length };
  }
  async findNames(ids: string[]) {
    return new Map([...this.names].filter(([id]) => ids.includes(id)));
  }
}

const facts = (overrides: Partial<HostFacts> = {}): HostFacts =>
  ({
    hostId: 'host1',
    userId: 'hostuser000000000000000001',
    displayName: 'Host',
    ownerStatus: 'ACTIVE',
    ownerDeletedAt: null,
    verificationStatus: 'APPROVED',
    isApproved: true,
    approvedAt: T,
    kycStatus: 'APPROVED',
    discoveryHiddenAt: T,
    bio: 'A bio that is long enough to pass.',
    languages: ['en'],
    profileImage: 'img',
    monetizationStatus: 'ACTIVE',
    settings: {},
    ...overrides,
  }) as HostFacts;

describe('admin directory handlers', () => {
  let session: ClerkSession | null;
  let directory: FakeDirectory;
  let handlers: ReturnType<typeof createDirectoryHandlers>;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const users = new InMemoryUserStore();
    users.seed({ clerkUserId: 'user_admin', role: 'ADMIN', status: 'ACTIVE' });
    users.seed({ clerkUserId: 'user_customer' });
    session = { userId: 'user_admin', sessionId: 'sess_1' };
    directory = new FakeDirectory();
    const deps: AdminAccessDeps & DirectoryDeps = {
      store: users,
      audit: new InMemoryAdminAuditStore(),
      requireSession: async () => {
        if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return session;
      },
      directory,
      discovery: { loadFacts: async (ids) => new Map(ids.map((id) => [id, facts({ hostId: id })])) },
    };
    handlers = createDirectoryHandlers(deps);
  });

  const get = (path: string) => new Request(`http://test${path}`);
  const params = (userId: string) => ({ params: Promise.resolve({ userId }) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assertions read arbitrary response JSON
  const body = async (response: Response) => (await response.json()) as { data?: any; error?: any };

  it('refuses signed-out callers and customers before reading any input', async () => {
    session = null;
    expect((await handlers.listUsers(get('/api/admin/users'))).status).toBe(401);
    session = { userId: 'user_customer', sessionId: 'sess_2' };
    for (const response of [
      await handlers.listUsers(get('/api/admin/users?status=NOPE')),
      await handlers.getUser(get('/api/admin/users/x'), params('cust0000000000000000001')),
      await handlers.auditLog(get('/api/admin/audit-log?from=bad')),
    ]) {
      expect(response.status).toBe(403);
      expect((await body(response)).error.code).toBe('ADMIN_REQUIRED');
    }
    expect(directory.lastUserFilter).toBeNull();
    expect(directory.lastAuditFilter).toBeNull();
  });

  it('lists users with masked contact details and passes filters through', async () => {
    directory.users = [directoryUser({ hostProfile: { id: 'host1', verificationStatus: 'APPROVED', isApproved: true } })];
    const response = await handlers.listUsers(get('/api/admin/users?q=customer%40example.com&status=ACTIVE,PENDING&kind=host&sort=name&page=2&pageSize=10'));
    expect(response.status).toBe(200);
    const { data } = await body(response);
    expect(data.items[0]).toEqual({
      userId: 'cust0000000000000000001',
      displayName: 'Test Customer',
      email: 'c•••r@example.com',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      deleted: false,
      createdAt: T.toISOString(),
      host: { hostId: 'host1', applicationStatus: 'APPROVED', isApproved: true },
    });
    expect(JSON.stringify(data)).not.toContain('customer@example.com');
    expect(JSON.stringify(data)).not.toContain('9876543210');
    expect(directory.lastUserFilter).toEqual({
      search: { kind: 'email', term: 'customer@example.com' },
      statuses: ['ACTIVE', 'PENDING'],
      role: undefined,
      kind: 'host',
      sort: 'name',
      limit: 10,
      offset: 10,
    });
  });

  it('rejects unknown filter values', async () => {
    for (const q of ['status=GONE', 'kind=robot', 'sort=email', 'role=HOST', 'pageSize=101', 'extra=1']) {
      expect((await handlers.listUsers(get(`/api/admin/users?${q}`))).status).toBe(422);
    }
  });

  it('describes one user: masked profile, customer and host capabilities, recent calls', async () => {
    directory.users = [directoryUser({ hostProfile: { id: 'host1', verificationStatus: 'APPROVED', isApproved: true } })];
    const { data } = await body(await handlers.getUser(get('/'), params('cust0000000000000000001')));
    expect(data.user).toMatchObject({ email: 'c•••r@example.com', phone: '•••••••••210', dateOfBirthProvided: true, ageVerified: false, deleted: false });
    expect(data.user).not.toHaveProperty('dateOfBirth');
    expect(data.capabilities.customer).toEqual({ accountInGoodStanding: true });
    // The fake host is removed from discovery: the server's discovery rules say why.
    expect(data.capabilities.host).toEqual({ applicationApproved: true, kycApproved: true, discoverable: false, discoveryGaps: ['REMOVED_BY_ADMIN'], monetizationActive: true });
    expect(data.host).toMatchObject({ hostId: 'host1', kyc: { applicationId: 'kyc1', status: 'APPROVED' }, monetization: { status: 'ACTIVE' }, rating: { average: '4.50', count: 3 } });
    expect(data.calls.asCustomer).toBe(1);
    expect(data.calls.asHost).toBe(1);
    expect(data.calls.recent.map((c: { role: string; chargedCoins: number }) => [c.role, c.chargedCoins])).toEqual([['CUSTOMER', 30], ['HOST', 0]]);
  });

  it('reports a customer with no host profile, and a restricted account', async () => {
    directory.users = [directoryUser({ status: 'BLOCKED', deletedAt: T })];
    const { data } = await body(await handlers.getUser(get('/'), params('cust0000000000000000001')));
    expect(data.host).toBeNull();
    expect(data.capabilities).toEqual({ customer: { accountInGoodStanding: false }, host: null });
    expect(data.user.deleted).toBe(true);
  });

  it('answers 404 for unknown or malformed user ids', async () => {
    expect((await body(await handlers.getUser(get('/'), params('nobody')))).error.code).toBe('USER_NOT_FOUND');
    expect((await handlers.getUser(get('/'), params('bad id!'))).status).toBe(404);
  });

  it('shows only allowed audit values, the reason, and admin names', async () => {
    directory.adminAudit = [
      {
        id: 'a1',
        adminId: 'admin00000000000000000001',
        action: 'ADMIN_ROLE_CONFIRMED',
        entityType: 'User',
        entityId: 'u1',
        oldValues: { role: 'CUSTOMER' },
        newValues: { role: 'ADMIN', clerkUserId: 'user_secretish', operatorContext: { host: 'laptop', user: 'ops' }, reason: 'Bootstrap admin' },
        createdAt: T,
      },
    ];
    const { data } = await body(await handlers.auditLog(get('/api/admin/audit-log')));
    expect(data.source).toBe('ADMIN');
    const [entry] = data.items;
    expect(entry).toMatchObject({ category: 'ACCESS', action: 'ADMIN_ROLE_CONFIRMED', actor: { id: 'admin00000000000000000001', role: 'ADMIN', name: 'Ops Admin' }, reason: 'Bootstrap admin', omittedFields: 2 });
    expect(entry.changes).toEqual([{ field: 'role', before: 'CUSTOMER', after: 'ADMIN' }]);
    expect(JSON.stringify(data)).not.toMatch(/user_secretish|laptop|operatorContext|clerkUserId/);
  });

  it('maps a category to its actions, intersects with an action, and reads the KYC trail separately', async () => {
    await handlers.auditLog(get('/api/admin/audit-log?category=FINANCIAL'));
    expect(directory.lastAuditFilter?.actions).toEqual(['WALLET_ADJUSTED', 'REFUND_REQUESTED', 'PAYMENT_RECONCILIATION_RUN']);
    await handlers.auditLog(get('/api/admin/audit-log?category=FINANCIAL&action=REFUND_REQUESTED'));
    expect(directory.lastAuditFilter?.actions).toEqual(['REFUND_REQUESTED']);

    directory.lastAuditSource = null;
    const mismatch = await body(await handlers.auditLog(get('/api/admin/audit-log?category=FINANCIAL&action=PRICING_UPDATED')));
    expect(mismatch.data).toMatchObject({ items: [], total: 0 });
    expect(directory.lastAuditSource).toBeNull();

    directory.kycAudit = [
      { id: 'k1', applicationId: 'app1', documentId: 'doc1', actorUserId: 'host-user-1', actorRole: 'HOST', action: 'DOCUMENT_ADDED', reason: null, metadata: { documentType: 'SELFIE_WITH_DOCUMENT', storagePath: 'h/SELFIE/x.png', mimeType: 'image/png' }, createdAt: T },
    ];
    const kyc = await body(await handlers.auditLog(get('/api/admin/audit-log?category=KYC&entityId=app1')));
    expect(directory.lastAuditSource).toBe('kyc');
    expect(directory.lastAuditFilter?.entityId).toBe('app1');
    expect(kyc.data.items[0]).toMatchObject({ source: 'KYC', category: 'KYC', actor: { role: 'HOST', name: null }, entity: { type: 'HostKycApplication', id: 'app1' }, documentId: 'doc1', omittedFields: 1 });
    expect(JSON.stringify(kyc.data)).not.toMatch(/storagePath|SELFIE\/x\.png|Private Host Name/);
  });

  it('reads a date range as whole India Standard Time days', async () => {
    await handlers.auditLog(get('/api/admin/audit-log?from=2026-12-01&to=2026-12-05'));
    expect(directory.lastAuditFilter?.from?.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(directory.lastAuditFilter?.to?.toISOString()).toBe('2026-12-05T18:30:00.000Z');
    expect((await handlers.auditLog(get('/api/admin/audit-log?from=2026-12-05&to=2026-12-01'))).status).toBe(422);
    expect((await handlers.auditLog(get('/api/admin/audit-log?action=drop table'))).status).toBe(422);
  });
});

describe('directory helpers', () => {
  it('masks contact details', () => {
    expect(maskEmail('bhaisam001@gmail.com')).toBe('b•••1@gmail.com');
    expect(maskEmail('ab@x.io')).toBe('a•••@x.io');
    expect(maskEmail(null)).toBeNull();
    expect(maskPhone('+91 98765 43210')).toBe('•••••••••210');
    expect(maskPhone(null)).toBeNull();
  });

  it('classifies search terms', () => {
    expect(classifySearch('Someone@Example.com')).toEqual({ kind: 'email', term: 'Someone@Example.com' });
    expect(classifySearch('+91 98765-43210')).toEqual({ kind: 'phone', term: '+919876543210' });
    expect(classifySearch('cj0egq16y41yksa4qtc45p4p')).toEqual({ kind: 'id', term: 'cj0egq16y41yksa4qtc45p4p' });
    expect(classifySearch('user_2abcDEF123')).toEqual({ kind: 'id', term: 'user_2abcDEF123' });
    expect(classifySearch('Priya')).toEqual({ kind: 'name', term: 'Priya' });
  });

  it('categorises actions and drops nested or unknown values', () => {
    expect(categoryOf('WALLET_ADJUSTED')).toBe('FINANCIAL');
    expect(categoryOf('PRICING_UPDATED')).toBe('CONFIGURATION');
    expect(categoryOf('HOST_DISCOVERY_HIDDEN')).toBe('HOST_REVIEW');
    expect(categoryOf('SOMETHING_NEW')).toBe('OTHER');
    const out = filterValues({ status: 'ACTIVE' }, { status: 'SUSPENDED', nested: { a: 1 }, secretToken: 'x', reason: 'r' }, new Set(['status', 'nested']));
    expect(out).toEqual({ changes: [{ field: 'status', before: 'ACTIVE', after: 'SUSPENDED' }], omittedFields: 2 });
  });
});
