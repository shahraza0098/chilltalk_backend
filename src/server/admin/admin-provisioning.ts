import { isInGoodStanding } from '@/server/hosts/host-access';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import type { ClerkUserJSON } from '@/server/users/clerk-user';
import type { StoredUser } from '@/server/users/user-store';
import type { AdminAuditValues } from './admin-audit';
import type { AdminRoleStore } from './admin-role-store';

/**
 * Controlled administrator provisioning, for the operator command only (`pnpm admin:role`).
 *
 * - The target is named by an existing Clerk user id; nothing is inferred from email addresses.
 * - The caller must repeat the id as confirmation, and name themselves as the operator.
 * - Granting requires the Clerk user to exist and not be banned or locked; the database user must
 *   exist, not be deleted, and be in good standing.
 * - The role change and its audit entry are one transaction; repeating a command is a no-op.
 * - Revoking the last active administrator needs an explicit override.
 */

export type ProvisioningErrorCode =
  | 'INVALID_CLERK_USER_ID'
  | 'CONFIRMATION_MISMATCH'
  | 'INVALID_OPERATOR'
  | 'UNKNOWN_CLERK_USER'
  | 'CLERK_UNAVAILABLE'
  | 'CLERK_USER_RESTRICTED'
  | 'DATABASE_USER_MISSING'
  | 'DATABASE_USER_DELETED'
  | 'ACCOUNT_RESTRICTED'
  | 'LAST_ADMIN';

export class ProvisioningError extends Error {
  constructor(
    readonly code: ProvisioningErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProvisioningError';
  }
}

export type ProvisioningDeps = { clerk: ClerkUserGateway; roles: AdminRoleStore };

export type RoleChangeRequest = {
  clerkUserId: string;
  /** Must equal `clerkUserId` exactly; guards against acting on the wrong account. */
  confirm: string;
  /** Who is running the command; recorded as the audit actor. */
  operator: string;
  /** Where the command ran (OS account and host), recorded for accountability. */
  operatorContext?: string;
};

const CLERK_USER_ID = /^user_[A-Za-z0-9]{20,40}$/;
const OPERATOR = /^[\p{L}\p{N} ._@-]{2,64}$/u;

function validate(request: RoleChangeRequest): { clerkUserId: string; actorId: string } {
  if (!CLERK_USER_ID.test(request.clerkUserId)) {
    throw new ProvisioningError('INVALID_CLERK_USER_ID', 'Expected a Clerk user id such as user_2abc...');
  }
  if (request.confirm !== request.clerkUserId) {
    throw new ProvisioningError('CONFIRMATION_MISMATCH', 'The confirmation does not match the Clerk user id. Nothing was changed.');
  }
  const operator = request.operator.trim();
  if (!OPERATOR.test(operator)) {
    throw new ProvisioningError('INVALID_OPERATOR', 'Name the operator running this command (2-64 letters, digits, spaces or ._@-).');
  }
  return { clerkUserId: request.clerkUserId, actorId: `cli:${operator}` };
}

async function fetchClerkUser(deps: ProvisioningDeps, clerkUserId: string): Promise<ClerkUserJSON> {
  let user: ClerkUserJSON | null;
  try {
    user = await deps.clerk.getUser(clerkUserId);
  } catch {
    throw new ProvisioningError('CLERK_UNAVAILABLE', 'Could not reach Clerk to verify the user. Nothing was changed.');
  }
  if (user === null) throw new ProvisioningError('UNKNOWN_CLERK_USER', 'Clerk has no user with this id. Nothing was changed.');
  return user;
}

function maskEmail(email: string | undefined): string | null {
  if (!email) return null;
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

export type AdminTarget = {
  clerkUserId: string;
  displayName: string;
  maskedEmail: string | null;
  clerkRestricted: boolean;
  database: Pick<StoredUser, 'id' | 'role' | 'status'> & { deleted: boolean } | null;
};

/** Read-only summary shown to the operator before they confirm. */
export async function inspectAdminTarget(deps: ProvisioningDeps, clerkUserId: string): Promise<AdminTarget> {
  if (!CLERK_USER_ID.test(clerkUserId)) {
    throw new ProvisioningError('INVALID_CLERK_USER_ID', 'Expected a Clerk user id such as user_2abc...');
  }
  const clerkUser = await fetchClerkUser(deps, clerkUserId);
  const row = await deps.roles.transaction(async (tx) => {
    const found = await tx.lockByClerkId(clerkUserId);
    return found;
  });
  const primaryEmail = clerkUser.email_addresses.find((e) => e.id === clerkUser.primary_email_address_id)?.email_address;
  return {
    clerkUserId,
    displayName: [clerkUser.first_name, clerkUser.last_name].filter(Boolean).join(' ') || clerkUser.username || '(no name)',
    maskedEmail: maskEmail(primaryEmail),
    clerkRestricted: clerkUser.banned === true || clerkUser.locked === true,
    database: row === null ? null : { id: row.id, role: row.role, status: row.status, deleted: row.deletedAt !== null },
  };
}

export type GrantOutcome = 'GRANTED' | 'ALREADY_ADMIN' | 'CONFIRMED_EXISTING';
export type RevokeOutcome = 'REVOKED' | 'NOT_ADMIN';

function context(request: RoleChangeRequest, clerkUserId: string): AdminAuditValues {
  return { clerkUserId, operatorContext: request.operatorContext ?? null };
}

/** Makes an existing user an administrator. */
export async function grantAdmin(deps: ProvisioningDeps, request: RoleChangeRequest): Promise<{ outcome: GrantOutcome; userId: string }> {
  const { clerkUserId, actorId } = validate(request);
  const clerkUser = await fetchClerkUser(deps, clerkUserId);
  if (clerkUser.banned === true || clerkUser.locked === true) {
    throw new ProvisioningError('CLERK_USER_RESTRICTED', 'This Clerk user is banned or locked. Nothing was changed.');
  }

  return deps.roles.transaction(async (tx) => {
    const row = await tx.lockByClerkId(clerkUserId);
    if (row === null) {
      throw new ProvisioningError(
        'DATABASE_USER_MISSING',
        'No database user exists for this Clerk user yet. They must sign in to the app once so their account is synced. Nothing was changed.',
      );
    }
    if (row.deletedAt !== null) throw new ProvisioningError('DATABASE_USER_DELETED', 'This account was deleted. Nothing was changed.');
    if (!isInGoodStanding(row)) throw new ProvisioningError('ACCOUNT_RESTRICTED', 'This account is suspended or blocked. Nothing was changed.');

    if (row.role === 'ADMIN') {
      // Already an administrator. If the role was set outside this command, bring it under audit once.
      if (await tx.hasAudit(row.id, ['ADMIN_ROLE_GRANTED', 'ADMIN_ROLE_CONFIRMED'])) return { outcome: 'ALREADY_ADMIN' as const, userId: row.id };
      await tx.appendAudit({
        actorId,
        action: 'ADMIN_ROLE_CONFIRMED',
        entityType: 'User',
        entityId: row.id,
        oldValues: { role: row.role },
        newValues: { role: row.role, ...context(request, clerkUserId) },
      });
      return { outcome: 'CONFIRMED_EXISTING' as const, userId: row.id };
    }

    await tx.setRole(row.id, 'ADMIN');
    await tx.appendAudit({
      actorId,
      action: 'ADMIN_ROLE_GRANTED',
      entityType: 'User',
      entityId: row.id,
      oldValues: { role: row.role },
      newValues: { role: 'ADMIN', ...context(request, clerkUserId) },
    });
    return { outcome: 'GRANTED' as const, userId: row.id };
  });
}

/**
 * Removes a user's administrator role. Works whether or not the Clerk user still exists, so a
 * compromised or departed administrator can always be revoked.
 */
export async function revokeAdmin(
  deps: ProvisioningDeps,
  request: RoleChangeRequest & { allowLastAdmin?: boolean },
): Promise<{ outcome: RevokeOutcome; userId: string }> {
  const { clerkUserId, actorId } = validate(request);
  return deps.roles.transaction(async (tx) => {
    const row = await tx.lockByClerkId(clerkUserId);
    if (row === null) throw new ProvisioningError('DATABASE_USER_MISSING', 'No database user exists for this Clerk user. Nothing was changed.');
    if (row.role !== 'ADMIN') return { outcome: 'NOT_ADMIN' as const, userId: row.id };

    const othersActive = (await tx.listActiveAdmins()).filter((admin) => admin.id !== row.id);
    if (othersActive.length === 0 && request.allowLastAdmin !== true) {
      throw new ProvisioningError(
        'LAST_ADMIN',
        'This is the last active administrator. Pass --allow-last-admin to revoke anyway. Nothing was changed.',
      );
    }
    await tx.setRole(row.id, 'CUSTOMER');
    await tx.appendAudit({
      actorId,
      action: 'ADMIN_ROLE_REVOKED',
      entityType: 'User',
      entityId: row.id,
      oldValues: { role: 'ADMIN' },
      newValues: { role: 'CUSTOMER', lastAdmin: othersActive.length === 0, ...context(request, clerkUserId) },
    });
    return { outcome: 'REVOKED' as const, userId: row.id };
  });
}

export type AdminListing = { userId: string; clerkUserId: string; status: StoredUser['status']; deleted: boolean; audited: boolean };

/** Every administrator, flagging any whose role was never granted or confirmed through this command. */
export async function listAdmins(deps: Pick<ProvisioningDeps, 'roles'>): Promise<AdminListing[]> {
  return deps.roles.transaction(async (tx) => {
    const admins = await tx.listAdmins();
    const listing: AdminListing[] = [];
    for (const admin of admins) {
      listing.push({
        userId: admin.id,
        clerkUserId: admin.clerkUserId,
        status: admin.status,
        deleted: admin.deletedAt !== null,
        audited: await tx.hasAudit(admin.id, ['ADMIN_ROLE_GRANTED', 'ADMIN_ROLE_CONFIRMED']),
      });
    }
    return listing;
  });
}
