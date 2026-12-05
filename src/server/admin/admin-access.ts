import { ApiError } from '@/lib/api/response';
import type { ClerkSession } from '@/lib/auth';
import { describeError, logger } from '@/lib/logger';
import { isInGoodStanding } from '@/server/hosts/host-access';
import type { StoredUser, UserStore } from '@/server/users/user-store';
import type { AdminAuditStore } from './admin-audit';

/**
 * Admin authorization. Access requires, all from trusted server-side state:
 *  1. a valid Clerk session (verified by the SDK; `requireSession`),
 *  2. a database user for that session with `role = ADMIN` (only the audited provisioning
 *     command changes `role`; client roles, Clerk metadata and request ids are never consulted),
 *  3. an account in good standing (not suspended, blocked or deleted).
 *
 * Multi-factor authentication is not enforced here: Clerk MFA requires a paid plan. See
 * docs/admin-access.md for the compensating controls.
 */

/** One denial audit entry per restricted administrator per window, so retries cannot flood the log. */
export const DENIAL_AUDIT_WINDOW_MS = 10 * 60 * 1000;

export type AdminAccessDeps = {
  store: UserStore;
  audit: AdminAuditStore;
  /** Resolves the verified Clerk session or throws a 401 `ApiError`. */
  requireSession: () => Promise<ClerkSession>;
  now?: () => Date;
};

export function adminRequired(): ApiError {
  return new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
}

export function isActiveAdmin(user: Pick<StoredUser, 'role' | 'status' | 'deletedAt'>): boolean {
  return user.role === 'ADMIN' && isInGoodStanding(user);
}

/** A suspended, blocked or deleted administrator tried to use an admin API: worth an audit entry. */
async function recordRestrictedAdminDenial(deps: AdminAccessDeps, admin: StoredUser): Promise<void> {
  const now = deps.now?.() ?? new Date();
  try {
    const recent = await deps.audit.countRecent(admin.id, 'ADMIN_ACCESS_DENIED_RESTRICTED', new Date(now.getTime() - DENIAL_AUDIT_WINDOW_MS));
    if (recent > 0) return;
    await deps.audit.record({
      actorId: admin.id,
      action: 'ADMIN_ACCESS_DENIED_RESTRICTED',
      entityType: 'User',
      entityId: admin.id,
      newValues: { status: admin.status, deleted: admin.deletedAt !== null },
    });
  } catch (error) {
    // The denial stands regardless; a failed audit write must not turn into access.
    logger.error('Could not record restricted admin denial', { adminUserId: admin.id, ...describeError(error) });
  }
}

/**
 * Resolves the signed-in caller to an active administrator, or throws 401 / 403. Runs before any
 * request input is read, so non-administrators learn nothing about admin APIs.
 */
export async function requireAdmin(deps: AdminAccessDeps): Promise<StoredUser> {
  const session = await deps.requireSession();
  const user = await deps.store.findByClerkId(session.userId);
  if (user === null || user.role !== 'ADMIN') throw adminRequired();
  if (!isInGoodStanding(user)) {
    logger.warn('Admin access denied: account restricted', { adminUserId: user.id, status: user.status });
    await recordRestrictedAdminDenial(deps, user);
    throw adminRequired();
  }
  return user;
}
