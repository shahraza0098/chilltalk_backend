import { and } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';

/**
 * Admin security audit trail, stored in the existing `AdminAuditLog` table. Entries name the actor,
 * the action, the target and safe context only: never passwords, tokens or identity document data.
 */

export type AdminAuditAction =
  /** A user was made an administrator by the provisioning command. */
  | 'ADMIN_ROLE_GRANTED'
  /** An administrator's role was removed by the provisioning command. */
  | 'ADMIN_ROLE_REVOKED'
  /** An existing administrator (role set outside the command) was confirmed and brought under audit. */
  | 'ADMIN_ROLE_CONFIRMED'
  /** A suspended, blocked or deleted administrator tried to use an admin API. */
  | 'ADMIN_ACCESS_DENIED_RESTRICTED'
  /** Host application review decisions (entityType HostProfile). */
  | 'HOST_APPLICATION_APPROVED'
  | 'HOST_APPLICATION_REJECTED'
  | 'HOST_APPLICATION_RESUBMISSION_REQUESTED'
  /** A decided host application was reopened for review (reverses an approval or rejection). */
  | 'HOST_APPLICATION_REOPENED'
  /** Moderation of changes an approved host proposed to their public profile. */
  | 'HOST_PROFILE_CHANGES_APPROVED'
  | 'HOST_PROFILE_CHANGES_REJECTED'
  /** An admin removed a host from discovery (and from receiving calls), or restored them. */
  | 'HOST_DISCOVERY_HIDDEN'
  | 'HOST_DISCOVERY_RESTORED'
  /** A new global pricing version was created (entityType PricingVersion). */
  | 'PRICING_UPDATED'
  /** Monetization decisions (entityType HostMonetization, entityId = host profile id). */
  | 'MONETIZATION_ACTIVATED'
  | 'MONETIZATION_REJECTED'
  | 'MONETIZATION_SUSPENDED'
  /** Coin packages (entityType CoinPackage). */
  | 'COIN_PACKAGE_CREATED'
  | 'COIN_PACKAGE_UPDATED'
  /** A manual coin credit or debit with its mandatory reason (entityType CoinWallet). */
  | 'WALLET_ADJUSTED'
  /** A refund was requested for a payment order (entityType PaymentOrder). */
  | 'REFUND_REQUESTED'
  /** An admin ran payment reconciliation. */
  | 'PAYMENT_RECONCILIATION_RUN';

/** Non-sensitive context: roles, statuses, reasons. */
export type AdminAuditValues = Record<string, string | number | boolean | null>;

export type AdminAuditEntry = {
  /** `User.id` of an administrator, or `cli:<operator>` for the provisioning command. */
  actorId: string;
  action: AdminAuditAction;
  entityType: 'User' | 'HostProfile' | 'PricingVersion' | 'HostMonetization' | 'CoinPackage' | 'CoinWallet' | 'PaymentOrder';
  entityId: string;
  oldValues?: AdminAuditValues | null;
  newValues?: AdminAuditValues | null;
};

export interface AdminAuditStore {
  record(entry: AdminAuditEntry): Promise<void>;
  /** Entries by this actor for this action since `since`; used to throttle repeated denials. */
  countRecent(actorId: string, action: AdminAuditAction, since: Date): Promise<number>;
}

export const prismaAdminAuditStore: AdminAuditStore = {
  async record(entry) {
    await db.orm.public.AdminAuditLog.create({
      adminId: entry.actorId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      oldValues: entry.oldValues ?? null,
      newValues: entry.newValues ?? null,
    });
  },
  async countRecent(actorId, action, since) {
    const { total } = await db.orm.public.AdminAuditLog.where((e) =>
      and(e.adminId.eq(actorId), e.action.eq(action), e.createdAt.gte(since)),
    ).aggregate((a) => ({ total: a.count() }));
    return total;
  },
};
