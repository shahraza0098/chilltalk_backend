import { isInGoodStanding } from '@/server/hosts/host-access';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { StoredUser, UserRole } from '@/server/users/user-store';
import type { AdminAuditEntry } from '../admin-audit';
import type { AdminRoleStore, AdminRoleTx } from '../admin-role-store';
import type { InMemoryAdminAuditStore } from './in-memory-admin-audit-store';

/**
 * Test double for `AdminRoleStore` over the in-memory user and audit stores. Transactions are
 * serialized, and role changes and audit entries are applied together only if the callback succeeds.
 */
export class InMemoryAdminRoleStore implements AdminRoleStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** When set, the next transaction throws this error after running its callback (forcing a rollback). */
  failNextCommit: Error | null = null;

  constructor(
    private readonly users: InMemoryUserStore,
    private readonly audit: InMemoryAdminAuditStore,
  ) {}

  transaction<T>(fn: (tx: AdminRoleTx) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const roles = new Map<string, UserRole>();
      const audits: AdminAuditEntry[] = [];
      const view = (): StoredUser[] => this.users.all().map((u) => (roles.has(u.id) ? { ...u, role: roles.get(u.id)! } : u));
      const tx: AdminRoleTx = {
        lockByClerkId: async (clerkUserId) => view().find((u) => u.clerkUserId === clerkUserId) ?? null,
        setRole: async (userId, role) => {
          roles.set(userId, role);
          return view().find((u) => u.id === userId)!;
        },
        listActiveAdmins: async () => view().filter((u) => u.role === 'ADMIN' && isInGoodStanding(u)),
        listAdmins: async () => view().filter((u) => u.role === 'ADMIN'),
        hasAudit: async (userId, actions) =>
          [...this.audit.entries, ...audits].some((e) => e.entityId === userId && actions.includes(e.action)),
        appendAudit: async (entry) => {
          audits.push(entry);
        },
      };
      const result = await fn(tx);
      if (this.failNextCommit) {
        const error = this.failNextCommit;
        this.failNextCommit = null;
        throw error;
      }
      for (const [id, role] of roles) this.users.patch(id, { role });
      for (const entry of audits) await this.audit.record(entry);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
