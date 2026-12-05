import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { clerkUser } from '@/server/users/testing/fixtures';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { requireAdmin } from './admin-access';
import { grantAdmin, inspectAdminTarget, listAdmins, ProvisioningError, revokeAdmin, type ProvisioningDeps } from './admin-provisioning';
import { InMemoryAdminAuditStore } from './testing/in-memory-admin-audit-store';
import { InMemoryAdminRoleStore } from './testing/in-memory-admin-role-store';

const TARGET = 'user_2TargetAaaaaaaaaaaaaaaaaa';
const OTHER = 'user_2OtherBbbbbbbbbbbbbbbbbbb';
const OPERATOR = 'Ops Person';

type ClerkFake = { banned?: boolean; locked?: boolean };

describe('admin provisioning', () => {
  let users: InMemoryUserStore;
  let audit: InMemoryAdminAuditStore;
  let roles: InMemoryAdminRoleStore;
  let clerkUsers: Map<string, ClerkFake>;
  let clerk: ClerkUserGateway & { getUser: ReturnType<typeof vi.fn> };
  let deps: ProvisioningDeps;
  let targetId: string;

  beforeEach(() => {
    users = new InMemoryUserStore();
    audit = new InMemoryAdminAuditStore();
    roles = new InMemoryAdminRoleStore(users, audit);
    clerkUsers = new Map([
      [TARGET, {}],
      [OTHER, {}],
    ]);
    clerk = {
      getUser: vi.fn(async (id: string) => {
        const fake = clerkUsers.get(id);
        if (!fake) return null;
        return Object.assign(clerkUser({ id, firstName: 'Tara', lastName: 'Get', email: 'tara@example.com' }), {
          banned: fake.banned ?? false,
          locked: fake.locked ?? false,
        });
      }),
      updateName: vi.fn(),
    };
    deps = { clerk, roles };
    targetId = users.seed({ clerkUserId: TARGET, name: 'Tara Get', status: 'PENDING' }).id;
  });

  const request = (overrides: Partial<{ clerkUserId: string; confirm: string; operator: string }> = {}) => ({
    clerkUserId: TARGET,
    confirm: TARGET,
    operator: OPERATOR,
    operatorContext: 'ops@server-1',
    ...overrides,
  });
  const role = (id = targetId) => users.all().find((u) => u.id === id)?.role;
  async function refused(promise: Promise<unknown>) {
    try {
      await promise;
      return 'no error';
    } catch (error) {
      if (error instanceof ProvisioningError) return error.code;
      throw error;
    }
  }

  describe('grant', () => {
    it('promotes an existing Clerk user and records it', async () => {
      await expect(grantAdmin(deps, request())).resolves.toEqual({ outcome: 'GRANTED', userId: targetId });
      expect(role()).toBe('ADMIN');
      expect(audit.entries).toEqual([
        expect.objectContaining({
          actorId: 'cli:Ops Person',
          action: 'ADMIN_ROLE_GRANTED',
          entityType: 'User',
          entityId: targetId,
          oldValues: { role: 'CUSTOMER' },
          newValues: { role: 'ADMIN', clerkUserId: TARGET, operatorContext: 'ops@server-1' },
        }),
      ]);
    });

    it('is idempotent', async () => {
      await grantAdmin(deps, request());
      await expect(grantAdmin(deps, request())).resolves.toEqual({ outcome: 'ALREADY_ADMIN', userId: targetId });
      expect(audit.entries).toHaveLength(1);
    });

    it('brings an admin set outside the command under audit, once, without changing it', async () => {
      users.patch(targetId, { role: 'ADMIN' }); // e.g. set by hand in the database
      expect((await listAdmins(deps)).map((a) => a.audited)).toEqual([false]);
      await expect(grantAdmin(deps, request())).resolves.toEqual({ outcome: 'CONFIRMED_EXISTING', userId: targetId });
      await expect(grantAdmin(deps, request())).resolves.toEqual({ outcome: 'ALREADY_ADMIN', userId: targetId });
      expect(audit.entries.map((e) => e.action)).toEqual(['ADMIN_ROLE_CONFIRMED']);
      expect((await listAdmins(deps)).map((a) => a.audited)).toEqual([true]);
    });

    it.each<[string, () => void, string]>([
      ['an unknown Clerk user', () => clerkUsers.delete(TARGET), 'UNKNOWN_CLERK_USER'],
      ['a banned Clerk user', () => clerkUsers.set(TARGET, { banned: true }), 'CLERK_USER_RESTRICTED'],
      ['a locked Clerk user', () => clerkUsers.set(TARGET, { locked: true }), 'CLERK_USER_RESTRICTED'],
      ['a Clerk user with no database user', () => clerkUsers.set('user_2NoRowCcccccccccccccccccc', {}), 'DATABASE_USER_MISSING'],
      ['a deleted account', () => users.patch(targetId, { deletedAt: new Date() }), 'DATABASE_USER_DELETED'],
      ['a suspended account', () => users.patch(targetId, { status: 'SUSPENDED' }), 'ACCOUNT_RESTRICTED'],
    ])('refuses %s and changes nothing', async (label, arrange, code) => {
      arrange();
      const id = label.includes('no database user') ? 'user_2NoRowCcccccccccccccccccc' : TARGET;
      expect(await refused(grantAdmin(deps, request({ clerkUserId: id, confirm: id })))).toBe(code);
      expect(role()).toBe('CUSTOMER');
      expect(audit.entries).toEqual([]);
    });

    it('refuses when Clerk cannot be reached', async () => {
      clerk.getUser.mockRejectedValueOnce(new Error('network down'));
      expect(await refused(grantAdmin(deps, request()))).toBe('CLERK_UNAVAILABLE');
      expect(role()).toBe('CUSTOMER');
    });

    it.each([
      ['a mismatched confirmation', { confirm: OTHER }, 'CONFIRMATION_MISMATCH'],
      ['a near-miss confirmation', { confirm: `${TARGET} ` }, 'CONFIRMATION_MISMATCH'],
      ['no confirmation', { confirm: '' }, 'CONFIRMATION_MISMATCH'],
      ['a malformed id', { clerkUserId: 'tara@example.com', confirm: 'tara@example.com' }, 'INVALID_CLERK_USER_ID'],
      ['no operator', { operator: ' ' }, 'INVALID_OPERATOR'],
      ['an operator name with markup', { operator: '<script>' }, 'INVALID_OPERATOR'],
    ])('rejects %s before touching anything', async (_label, overrides, code) => {
      expect(await refused(grantAdmin(deps, request(overrides)))).toBe(code);
      expect(clerk.getUser).not.toHaveBeenCalled();
      expect(role()).toBe('CUSTOMER');
    });

    it('rolls back the role if the audit entry cannot be committed', async () => {
      roles.failNextCommit = new Error('commit failed');
      await expect(grantAdmin(deps, request())).rejects.toThrow('commit failed');
      expect(role()).toBe('CUSTOMER');
      expect(audit.entries).toEqual([]);
    });

    it('does not touch unrelated accounts', async () => {
      const otherId = users.seed({ clerkUserId: OTHER }).id;
      await grantAdmin(deps, request());
      expect(role(otherId)).toBe('CUSTOMER');
    });

    it('takes effect on the next admin request', async () => {
      const authDeps = {
        store: users,
        audit,
        requireSession: async () => ({ userId: TARGET, sessionId: 's' }),
      };
      await expect(requireAdmin(authDeps)).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });
      await grantAdmin(deps, request());
      await expect(requireAdmin(authDeps)).resolves.toMatchObject({ id: targetId });
      users.seed({ clerkUserId: OTHER, role: 'ADMIN', status: 'ACTIVE' });
      await revokeAdmin(deps, request());
      await expect(requireAdmin(authDeps)).rejects.toBeInstanceOf(ApiError);
    });
  });

  describe('revoke', () => {
    beforeEach(async () => {
      await grantAdmin(deps, request());
      audit.entries.length = 0;
    });

    it('demotes an admin when another active admin remains, and records it', async () => {
      users.seed({ clerkUserId: OTHER, role: 'ADMIN', status: 'ACTIVE' });
      await expect(revokeAdmin(deps, request())).resolves.toEqual({ outcome: 'REVOKED', userId: targetId });
      expect(role()).toBe('CUSTOMER');
      expect(audit.entries).toEqual([
        expect.objectContaining({ action: 'ADMIN_ROLE_REVOKED', actorId: 'cli:Ops Person', oldValues: { role: 'ADMIN' } }),
      ]);
    });

    it('refuses to remove the last active admin unless told to', async () => {
      expect(await refused(revokeAdmin(deps, request()))).toBe('LAST_ADMIN');
      expect(role()).toBe('ADMIN');
      await expect(revokeAdmin(deps, { ...request(), allowLastAdmin: true })).resolves.toMatchObject({ outcome: 'REVOKED' });
      expect(audit.entries[0]?.newValues).toMatchObject({ lastAdmin: true });
    });

    it('works even when the Clerk user no longer exists', async () => {
      users.seed({ clerkUserId: OTHER, role: 'ADMIN', status: 'ACTIVE' });
      clerkUsers.delete(TARGET);
      await expect(revokeAdmin(deps, request())).resolves.toMatchObject({ outcome: 'REVOKED' });
      expect(clerk.getUser).toHaveBeenCalledTimes(1); // only the earlier grant
    });

    it('is a no-op for a non-admin and requires confirmation', async () => {
      users.seed({ clerkUserId: OTHER });
      await expect(revokeAdmin(deps, request({ clerkUserId: OTHER, confirm: OTHER }))).resolves.toMatchObject({ outcome: 'NOT_ADMIN' });
      expect(await refused(revokeAdmin(deps, request({ confirm: OTHER })))).toBe('CONFIRMATION_MISMATCH');
      expect(role()).toBe('ADMIN');
      expect(audit.entries).toEqual([]);
    });
  });

  it('shows the operator a masked summary before confirming', async () => {
    await expect(inspectAdminTarget(deps, TARGET)).resolves.toEqual({
      clerkUserId: TARGET,
      displayName: 'Tara Get',
      maskedEmail: 't***@example.com',
      clerkRestricted: false,
      database: { id: targetId, role: 'CUSTOMER', status: 'PENDING', deleted: false },
    });
  });
});

describe('no HTTP path to admin provisioning', () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  }

  it('no route handler imports the role store or provisioning code', () => {
    const routes = files(join(process.cwd(), 'src', 'app')).filter((f) => /\.(ts|tsx|js|jsx)$/.test(f));
    expect(routes.length).toBeGreaterThan(0);
    for (const file of routes) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/admin-provisioning|admin-role-store/);
    }
  });

  it('the role store is imported only by provisioning code and the operator script', () => {
    const importers = files(join(process.cwd(), 'src'))
      .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f) && !f.includes(`${join('admin', 'testing')}`))
      .filter((f) => /from '[^']*admin-role-store'/.test(readFileSync(f, 'utf8')))
      .map((f) => f.replace(/\\/g, '/').replace(/.*\/src\//, 'src/'));
    // (scripts/admin-role.ts, outside src/, is the other importer.)
    expect(importers).toEqual(['src/server/admin/admin-provisioning.ts']);
  });
});
