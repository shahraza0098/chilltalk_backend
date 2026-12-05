import { ApiError } from '@/lib/api/response';
import { getOrProvisionUser, type UserProfileDeps } from '@/server/users/user-profile';
import type { StoredUser } from '@/server/users/user-store';
import type { HostStore, HostVerificationStatus, MonetizationStatus, StoredHostProfile } from './host-store';

/**
 * Server-side host authorization. Every decision is derived from database state loaded for the
 * caller's Clerk session; client-supplied roles or "host mode" flags are never consulted.
 *
 * The capabilities are nested, each implying the one before:
 *   signed-in user  ->  host applicant  ->  approved host  ->  monetization-eligible host
 * Having a HostProfile row alone grants nothing beyond "applicant".
 */

export type HostAccess = {
  /** `NOT_SUBMITTED` when the user has no host profile. */
  applicationStatus: HostVerificationStatus;
  /** The user has submitted a host application, whatever its outcome. */
  hasApplied: boolean;
  /** An admin approved the application and the account is in good standing. */
  isApprovedHost: boolean;
  /** Approved, and the monetization qualification has been activated by an admin. */
  isMonetizationEligible: boolean;
};

const RESTRICTED_STATUSES: ReadonlySet<StoredUser['status']> = new Set(['SUSPENDED', 'BLOCKED']);

export function isInGoodStanding(user: Pick<StoredUser, 'status' | 'deletedAt'>): boolean {
  return user.deletedAt === null && !RESTRICTED_STATUSES.has(user.status);
}

export function resolveHostAccess(
  user: Pick<StoredUser, 'status' | 'deletedAt'>,
  profile: Pick<StoredHostProfile, 'verificationStatus' | 'isApproved'> | null,
  monetizationStatus: MonetizationStatus | null,
): HostAccess {
  const applicationStatus = profile?.verificationStatus ?? 'NOT_SUBMITTED';
  // Approval needs both the review outcome and the approval flag; neither is trusted alone.
  const isApprovedHost =
    isInGoodStanding(user) && profile !== null && profile.verificationStatus === 'APPROVED' && profile.isApproved;
  return {
    applicationStatus,
    hasApplied: applicationStatus !== 'NOT_SUBMITTED',
    isApprovedHost,
    isMonetizationEligible: isApprovedHost && monetizationStatus === 'ACTIVE',
  };
}

export type HostAccessDeps = UserProfileDeps & { hosts: HostStore };

export type HostContext = {
  user: StoredUser;
  profile: StoredHostProfile | null;
  monetizationStatus: MonetizationStatus | null;
  access: HostAccess;
};

export type HostContextWithProfile = HostContext & { profile: StoredHostProfile };

/** Loads the caller's user, host profile and derived access. Throws 404 for a missing or deleted user. */
export async function loadHostContext(deps: HostAccessDeps, clerkUserId: string): Promise<HostContext> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  return deps.hosts.transaction(async (tx) => {
    const profile = await tx.findProfile(user.id);
    const monetizationStatus = profile === null ? null : await tx.findMonetizationStatus(profile.id);
    return { user, profile, monetizationStatus, access: resolveHostAccess(user, profile, monetizationStatus) };
  });
}

function assertGoodStanding(user: StoredUser): void {
  if (!isInGoodStanding(user)) throw accountRestricted();
}

export function accountRestricted(): ApiError {
  return new ApiError(403, 'ACCOUNT_RESTRICTED', 'Your account is restricted.');
}

/** Requires a submitted host application, in any review state. */
export async function requireHostApplicant(deps: HostAccessDeps, clerkUserId: string): Promise<HostContextWithProfile> {
  const context = await loadHostContext(deps, clerkUserId);
  assertGoodStanding(context.user);
  if (!context.access.hasApplied || context.profile === null) {
    throw new ApiError(403, 'HOST_APPLICATION_REQUIRED', 'You have not applied to become a host.');
  }
  return { ...context, profile: context.profile };
}

/** Requires an admin-approved host whose account is in good standing. */
export async function requireApprovedHost(deps: HostAccessDeps, clerkUserId: string): Promise<HostContextWithProfile> {
  const context = await requireHostApplicant(deps, clerkUserId);
  if (!context.access.isApprovedHost) {
    throw new ApiError(403, 'HOST_NOT_APPROVED', 'Your host application has not been approved.');
  }
  return context;
}

/** Requires an approved host whose monetization has been activated. */
export async function requireMonetizationEligibleHost(
  deps: HostAccessDeps,
  clerkUserId: string,
): Promise<HostContextWithProfile> {
  const context = await requireApprovedHost(deps, clerkUserId);
  if (!context.access.isMonetizationEligible) {
    throw new ApiError(403, 'HOST_NOT_MONETIZED', 'Monetization is not active for your host account.');
  }
  return context;
}
