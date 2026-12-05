import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { ClerkSession } from '@/lib/auth';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { AdminAccessDeps } from './admin-access';
import { resolveConsoleAccess } from './console-access';
import { InMemoryAdminAuditStore } from './testing/in-memory-admin-audit-store';

describe('resolveConsoleAccess', () => {
  let users: InMemoryUserStore;
  let audit: InMemoryAdminAuditStore;
  let session: ClerkSession | null;
  let deps: AdminAccessDeps;
  let adminId: string;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    users = new InMemoryUserStore();
    audit = new InMemoryAdminAuditStore();
    adminId = users.seed({ clerkUserId: 'user_admin', role: 'ADMIN', status: 'ACTIVE', name: 'Asha Admin', email: 'asha@example.com' }).id;
    users.seed({ clerkUserId: 'user_customer' });
    session = { userId: 'user_admin', sessionId: 'sess_1' };
    deps = {
      store: users,
      audit,
      requireSession: async () => {
        if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return session;
      },
    };
  });

  it('admits an active administrator and exposes only id and name', async () => {
    const access = await resolveConsoleAccess(deps);
    expect(access).toEqual({ kind: 'admin', admin: { id: adminId, name: 'Asha Admin' } });
  });

  it('sends a signed-out visitor to sign-in', async () => {
    session = null;
    await expect(resolveConsoleAccess(deps)).resolves.toEqual({ kind: 'signed-out' });
  });

  it('hides the console from a signed-in customer', async () => {
    session = { userId: 'user_customer', sessionId: 'sess_2' };
    await expect(resolveConsoleAccess(deps)).resolves.toEqual({ kind: 'forbidden' });
  });

  it('hides the console from a session with no database user', async () => {
    session = { userId: 'user_unknown', sessionId: 'sess_3' };
    await expect(resolveConsoleAccess(deps)).resolves.toEqual({ kind: 'forbidden' });
  });

  it.each(['SUSPENDED', 'BLOCKED'] as const)('hides the console from a %s administrator and audits the attempt', async (status) => {
    users.patch(adminId, { status });
    await expect(resolveConsoleAccess(deps)).resolves.toEqual({ kind: 'forbidden' });
    expect(audit.entries.map((e) => e.action)).toEqual(['ADMIN_ACCESS_DENIED_RESTRICTED']);
  });

  it('hides the console from a deleted administrator', async () => {
    users.patch(adminId, { deletedAt: new Date('2026-12-01T00:00:00.000Z') });
    await expect(resolveConsoleAccess(deps)).resolves.toEqual({ kind: 'forbidden' });
  });

  it('propagates infrastructure failures instead of failing open', async () => {
    const failure = new Error('database unavailable');
    deps.store = { ...users, findByClerkId: async () => Promise.reject(failure) } as unknown as AdminAccessDeps['store'];
    await expect(resolveConsoleAccess(deps)).rejects.toBe(failure);
  });
});
