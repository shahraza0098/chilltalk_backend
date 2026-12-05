import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { ClerkSession } from '@/lib/auth';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { DENIAL_AUDIT_WINDOW_MS, requireAdmin, type AdminAccessDeps } from './admin-access';
import { InMemoryAdminAuditStore } from './testing/in-memory-admin-audit-store';

const ADMIN = 'user_clerk_admin';
const CUSTOMER = 'user_clerk_customer';

describe('requireAdmin', () => {
  let users: InMemoryUserStore;
  let audit: InMemoryAdminAuditStore;
  let session: ClerkSession | null;
  let now: Date;
  let deps: AdminAccessDeps;
  let adminId: string;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    users = new InMemoryUserStore();
    now = new Date('2026-11-22T10:00:00.000Z');
    audit = new InMemoryAdminAuditStore(() => now);
    adminId = users.seed({ clerkUserId: ADMIN, role: 'ADMIN', status: 'ACTIVE' }).id;
    users.seed({ clerkUserId: CUSTOMER });
    session = { userId: ADMIN, sessionId: 'sess_1' };
    deps = {
      store: users,
      audit,
      now: () => now,
      requireSession: async () => {
        if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return session;
      },
    };
  });

  async function denial() {
    try {
      await requireAdmin(deps);
      return null;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return error;
    }
  }

  it('allows an active admin', async () => {
    await expect(requireAdmin(deps)).resolves.toMatchObject({ id: adminId, role: 'ADMIN' });
    expect(audit.entries).toEqual([]);
  });

  it('allows an admin whose account is still PENDING (no flow sets ACTIVE yet)', async () => {
    users.patch(adminId, { status: 'PENDING' });
    await expect(requireAdmin(deps)).resolves.toMatchObject({ id: adminId });
  });

  it('rejects unauthenticated callers with 401', async () => {
    session = null;
    expect((await denial())?.status).toBe(401);
  });

  it.each([
    ['a customer', CUSTOMER],
    ['an unknown Clerk user', 'user_clerk_nobody'],
  ])('refuses %s without auditing', async (_label, userId) => {
    session = { userId, sessionId: 's' };
    expect(await denial()).toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    expect(audit.entries).toEqual([]);
  });

  it.each([
    ['suspended', { status: 'SUSPENDED' as const }, { status: 'SUSPENDED', deleted: false }],
    ['blocked', { status: 'BLOCKED' as const }, { status: 'BLOCKED', deleted: false }],
    ['deleted', { deletedAt: new Date() }, { status: 'ACTIVE', deleted: true }],
  ])('refuses a %s admin and records it', async (_label, values, recorded) => {
    users.patch(adminId, values);
    expect(await denial()).toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    expect(audit.entries).toEqual([
      expect.objectContaining({ actorId: adminId, action: 'ADMIN_ACCESS_DENIED_RESTRICTED', entityType: 'User', entityId: adminId, newValues: recorded }),
    ]);
  });

  it('records repeated restricted-admin denials at most once per window', async () => {
    users.patch(adminId, { status: 'SUSPENDED' });
    for (let i = 0; i < 5; i++) await denial();
    expect(audit.entries).toHaveLength(1);
    now = new Date(now.getTime() + DENIAL_AUDIT_WINDOW_MS + 1);
    await denial();
    expect(audit.entries).toHaveLength(2);
  });

  it('still denies when the denial cannot be recorded', async () => {
    users.patch(adminId, { status: 'BLOCKED' });
    audit.failNextRecord = new Error('db down');
    expect(await denial()).toMatchObject({ code: 'ADMIN_REQUIRED' });
  });

  it('cannot be bypassed with client-controlled role metadata', async () => {
    // A customer whose session carries forged / user-editable role claims is still not an admin:
    // only the database role is consulted.
    session = Object.assign({ userId: CUSTOMER, sessionId: 's' }, {
      sessionClaims: { metadata: { role: 'ADMIN' }, publicMetadata: { role: 'ADMIN' } },
      role: 'ADMIN',
    });
    expect(await denial()).toMatchObject({ code: 'ADMIN_REQUIRED' });
  });

  it('reflects role changes on the very next request', async () => {
    await expect(requireAdmin(deps)).resolves.toBeTruthy();
    users.patch(adminId, { role: 'CUSTOMER' });
    expect(await denial()).toMatchObject({ code: 'ADMIN_REQUIRED' });
    users.patch(adminId, { role: 'ADMIN' });
    await expect(requireAdmin(deps)).resolves.toBeTruthy();
  });
});
