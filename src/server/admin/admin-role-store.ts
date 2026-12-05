import { and } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import { USER_COLUMNS, type StoredUser, type UserRole } from '@/server/users/user-store';
import type { AdminAuditAction, AdminAuditEntry } from './admin-audit';

/**
 * Persistence for administrator role changes. This is the only code that writes `User.role`, and
 * it is used only by the operator command (`scripts/admin-role.ts`): no HTTP route imports it. The
 * role change and its audit entry are written in the same transaction.
 */

export interface AdminRoleTx {
  /** Returns the user, row-locked until the transaction ends, or null. */
  lockByClerkId(clerkUserId: string): Promise<StoredUser | null>;
  setRole(userId: string, role: UserRole): Promise<StoredUser>;
  /** Administrators in good standing (role ADMIN, not suspended, blocked or deleted). */
  listActiveAdmins(): Promise<StoredUser[]>;
  /** Every user with role ADMIN, whatever their standing. */
  listAdmins(): Promise<StoredUser[]>;
  /** True when an audit entry with one of these actions exists for the user. */
  hasAudit(userId: string, actions: AdminAuditAction[]): Promise<boolean>;
  appendAudit(entry: AdminAuditEntry): Promise<void>;
}

export interface AdminRoleStore {
  transaction<T>(fn: (tx: AdminRoleTx) => Promise<T>): Promise<T>;
}

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function prismaAdminRoleTx(tx: PrismaTx): AdminRoleTx {
  const { User, AdminAuditLog } = tx.orm.public;
  return {
    lockByClerkId(clerkUserId) {
      return User.select(...USER_COLUMNS).where({ clerkUserId }).forNoKeyUpdate().first();
    },
    async setRole(userId, role) {
      const row = await User.where({ id: userId }).select(...USER_COLUMNS).update({ role });
      if (row === null) throw new Error('User disappeared inside its own transaction');
      return row;
    },
    async listActiveAdmins() {
      return User.select(...USER_COLUMNS)
        .where((u) => and(u.role.eq('ADMIN'), u.status.in(['PENDING', 'ACTIVE']), u.deletedAt.isNull()))
        .all();
    },
    async listAdmins() {
      return User.select(...USER_COLUMNS).where({ role: 'ADMIN' }).orderBy((u) => u.createdAt.asc()).all();
    },
    async hasAudit(userId, actions) {
      const { total } = await AdminAuditLog.where((e) =>
        and(e.entityType.eq('User'), e.entityId.eq(userId), e.action.in(actions)),
      ).aggregate((a) => ({ total: a.count() }));
      return total > 0;
    },
    async appendAudit(entry) {
      await AdminAuditLog.create({
        adminId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        oldValues: entry.oldValues ?? null,
        newValues: entry.newValues ?? null,
      });
    },
  };
}

export const prismaAdminRoleStore: AdminRoleStore = {
  transaction(fn) {
    return db.transaction((tx) => fn(prismaAdminRoleTx(tx)));
  },
};
