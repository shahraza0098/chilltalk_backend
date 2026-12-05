import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { StoredUser } from '@/server/users/user-store';
import {
  requireApprovedHost,
  requireHostApplicant,
  requireMonetizationEligibleHost,
  resolveHostAccess,
  type HostAccessDeps,
} from './host-access';
import type { HostVerificationStatus, MonetizationStatus } from './host-store';
import { InMemoryHostStore } from './testing/in-memory-host-store';

const ACTIVE_USER = { status: 'ACTIVE', deletedAt: null } as const;

describe('resolveHostAccess', () => {
  it.each<[string, Pick<StoredUser, 'status' | 'deletedAt'>, HostVerificationStatus | null, boolean, MonetizationStatus | null, [boolean, boolean, boolean]]>([
    ['no profile', ACTIVE_USER, null, false, null, [false, false, false]],
    ['unsubmitted profile', ACTIVE_USER, 'NOT_SUBMITTED', false, null, [false, false, false]],
    ['pending', ACTIVE_USER, 'PENDING', false, null, [true, false, false]],
    ['under review', ACTIVE_USER, 'UNDER_REVIEW', false, null, [true, false, false]],
    ['rejected', ACTIVE_USER, 'REJECTED', false, null, [true, false, false]],
    ['approval flag without APPROVED status', ACTIVE_USER, 'PENDING', true, 'ACTIVE', [true, false, false]],
    ['APPROVED status without approval flag', ACTIVE_USER, 'APPROVED', false, 'ACTIVE', [true, false, false]],
    ['approved, not monetized', ACTIVE_USER, 'APPROVED', true, null, [true, true, false]],
    ['approved, monetization rejected', ACTIVE_USER, 'APPROVED', true, 'REJECTED', [true, true, false]],
    ['approved, awaiting monetization review', ACTIVE_USER, 'APPROVED', true, 'PENDING_REVIEW', [true, true, false]],
    ['approved, monetization suspended', ACTIVE_USER, 'APPROVED', true, 'SUSPENDED', [true, true, false]],
    ['approved and monetized', ACTIVE_USER, 'APPROVED', true, 'ACTIVE', [true, true, true]],
    ['approved, account pending', { status: 'PENDING', deletedAt: null }, 'APPROVED', true, 'ACTIVE', [true, true, true]],
    ['approved, account suspended', { status: 'SUSPENDED', deletedAt: null }, 'APPROVED', true, 'ACTIVE', [true, false, false]],
    ['approved, account blocked', { status: 'BLOCKED', deletedAt: null }, 'APPROVED', true, 'ACTIVE', [true, false, false]],
    ['approved, account deleted', { status: 'ACTIVE', deletedAt: new Date() }, 'APPROVED', true, 'ACTIVE', [true, false, false]],
  ])('%s', (_label, user, status, isApproved, monetization, [hasApplied, isApprovedHost, isMonetizationEligible]) => {
    const profile = status === null ? null : { verificationStatus: status, isApproved };
    expect(resolveHostAccess(user, profile, monetization)).toEqual({
      applicationStatus: status ?? 'NOT_SUBMITTED',
      hasApplied,
      isApprovedHost,
      isMonetizationEligible,
    });
  });
});

describe('host authorization guards', () => {
  let users: InMemoryUserStore;
  let hosts: InMemoryHostStore;
  let deps: HostAccessDeps;

  beforeEach(() => {
    users = new InMemoryUserStore();
    hosts = new InMemoryHostStore(users);
    const clerk: ClerkUserGateway = { getUser: vi.fn(async () => null), updateName: vi.fn() };
    deps = { store: users, clerk, hosts };
  });

  function seedHost(
    clerkUserId: string,
    verificationStatus: HostVerificationStatus | null,
    { isApproved = verificationStatus === 'APPROVED', monetization = null as MonetizationStatus | null, status = 'ACTIVE' as StoredUser['status'] } = {},
  ) {
    const user = users.seed({ clerkUserId, status });
    if (verificationStatus !== null) {
      const profile = hosts.seedProfile({ userId: user.id, verificationStatus, isApproved });
      if (monetization !== null) hosts.setMonetizationStatus(profile.id, monetization);
    }
  }

  async function codeOf(guard: Promise<unknown>): Promise<string | null> {
    try {
      await guard;
      return null;
    } catch (error) {
      if (error instanceof ApiError) return error.code;
      throw error;
    }
  }

  it.each<[string, HostVerificationStatus | null, Parameters<typeof seedHost>[2], [string | null, string | null, string | null]]>([
    ['plain user', null, {}, ['HOST_APPLICATION_REQUIRED', 'HOST_APPLICATION_REQUIRED', 'HOST_APPLICATION_REQUIRED']],
    ['unsubmitted profile', 'NOT_SUBMITTED', {}, ['HOST_APPLICATION_REQUIRED', 'HOST_APPLICATION_REQUIRED', 'HOST_APPLICATION_REQUIRED']],
    ['pending applicant', 'PENDING', {}, [null, 'HOST_NOT_APPROVED', 'HOST_NOT_APPROVED']],
    ['rejected applicant', 'REJECTED', {}, [null, 'HOST_NOT_APPROVED', 'HOST_NOT_APPROVED']],
    ['approved host', 'APPROVED', {}, [null, null, 'HOST_NOT_MONETIZED']],
    ['host awaiting monetization review', 'APPROVED', { monetization: 'PENDING_REVIEW' }, [null, null, 'HOST_NOT_MONETIZED']],
    ['monetized host', 'APPROVED', { monetization: 'ACTIVE' }, [null, null, null]],
    ['suspended monetized host', 'APPROVED', { monetization: 'ACTIVE', status: 'SUSPENDED' }, ['ACCOUNT_RESTRICTED', 'ACCOUNT_RESTRICTED', 'ACCOUNT_RESTRICTED']],
  ])('%s', async (_label, verificationStatus, options, [applicant, approved, monetized]) => {
    seedHost('user_clerk_x', verificationStatus, options);
    expect(await codeOf(requireHostApplicant(deps, 'user_clerk_x'))).toBe(applicant);
    expect(await codeOf(requireApprovedHost(deps, 'user_clerk_x'))).toBe(approved);
    expect(await codeOf(requireMonetizationEligibleHost(deps, 'user_clerk_x'))).toBe(monetized);
  });

  it("resolves the caller's own profile", async () => {
    seedHost('user_clerk_a', 'APPROVED');
    seedHost('user_clerk_b', 'APPROVED');
    const context = await requireApprovedHost(deps, 'user_clerk_b');
    expect(context.user.clerkUserId).toBe('user_clerk_b');
    expect(context.profile.userId).toBe(context.user.id);
  });

  it('returns 404 for an unknown or deleted user', async () => {
    users.seed({ clerkUserId: 'user_clerk_gone', deletedAt: new Date() });
    expect(await codeOf(requireHostApplicant(deps, 'user_clerk_gone'))).toBe('USER_NOT_FOUND');
    expect(await codeOf(requireHostApplicant(deps, 'user_clerk_nobody'))).toBe('USER_NOT_FOUND');
  });
});
