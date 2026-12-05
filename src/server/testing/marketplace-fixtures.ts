import { vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import type { HostCallSettings } from '@/server/discovery/discovery-rules';
import type { MonetizationStatus, StoredHostProfile } from '@/server/hosts/host-store';
import { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import type { KycStatus } from '@/server/kyc/kyc-store';
import { FakeKycStorage } from '@/server/kyc/testing/fake-kyc-storage';
import { InMemoryPresenceService } from '@/server/presence/testing/in-memory-presence';
import type { PricingVersion } from '@/server/pricing/pricing-rules';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import type { StoredUser } from '@/server/users/user-store';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { InMemoryMarketplace } from './in-memory-marketplace';

/**
 * A complete in-memory world for the Steps 9–13 modules: users, host profiles, KYC, presence,
 * pricing, qualification, monetization and admin audit, with a controllable clock and session.
 * Everything here is simulated test data; none of it represents a real call or user.
 */
export function createMarketplaceWorld(start = new Date('2026-11-23T10:00:00.000Z')) {
  let now = start;
  const clock = () => now;
  const users = new InMemoryUserStore();
  const hosts = new InMemoryHostStore(users, clock);
  const market = new InMemoryMarketplace(users, hosts, clock);
  const presence = new InMemoryPresenceService();
  const audit = new InMemoryAdminAuditStore(clock);
  const imageStorage = new FakeKycStorage();
  let session: string | null = null;
  let seq = 0;

  const deps = {
    store: users,
    clerk: { getUser: vi.fn(async () => null), updateName: vi.fn() } as unknown as ClerkUserGateway,
    hosts,
    discovery: market.discovery,
    presence,
    callSettings: market.callSettings,
    pricing: market.pricing,
    qualification: market.qualification,
    monetization: market.monetization,
    imageStorage,
    audit,
    now: clock,
    requireClerkUserId: async () => {
      if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return session;
    },
    requireSession: async () => {
      if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return { userId: session, sessionId: 'sess_test' };
    },
  };

  function user(values: Partial<StoredUser> = {}): StoredUser {
    seq++;
    return users.seed({ clerkUserId: `user_clerk_${seq}`, name: `User ${seq}`, status: 'ACTIVE', ...values });
  }

  type HostOptions = {
    name?: string;
    owner?: Partial<StoredUser>;
    profile?: Partial<StoredHostProfile>;
    kyc?: KycStatus | null;
    categories?: string[];
    settings?: Partial<HostCallSettings>;
    monetization?: MonetizationStatus;
    hidden?: boolean;
  };

  /** A host that passes every discovery condition unless the options say otherwise. */
  function host(options: HostOptions = {}) {
    const owner = user({ name: options.name ?? `Host ${seq + 1}`, ...options.owner });
    const profile = hosts.seedProfile(
      {
        userId: owner.id,
        bio: 'I love long conversations about books, music and travel.',
        languages: ['en', 'hi'],
        profileImage: `host-photo-${owner.id}/a.jpg`,
        verificationStatus: 'APPROVED',
        isApproved: true,
        applicationReviewedAt: new Date(start.getTime() - 86_400_000 + seq * 1000),
        ...options.profile,
      },
      options.categories ?? [],
    );
    if (options.kyc !== null) market.setKyc(profile.id, options.kyc ?? 'APPROVED');
    if (options.settings) market.setSettings(profile.id, options.settings);
    if (options.monetization) market.seedMonetization(profile.id, { status: options.monetization });
    if (options.hidden) market.setHidden(profile.id, true);
    return { owner, hostId: profile.id };
  }

  async function seedPricing(values: Partial<PricingVersion> = {}): Promise<PricingVersion> {
    return market.pricing.transaction(async (tx) => {
      const latest = await tx.findLatest();
      return tx.insert({
        version: (latest?.version ?? 0) + 1,
        audioCoinsPerMinute: 20,
        videoCoinsPerMinute: 30,
        coinValuePaise: 100,
        platformCommissionBps: 3000,
        billingIntervalSeconds: 60,
        effectiveFrom: new Date(now.getTime() - 1000),
        createdBy: 'seed-admin',
        reason: 'Seeded test pricing',
        ...values,
      });
    });
  }

  return {
    users,
    hosts,
    market,
    presence,
    audit,
    imageStorage,
    deps,
    clock,
    user,
    host,
    seedPricing,
    admin: (values: Partial<StoredUser> = {}) => user({ role: 'ADMIN', name: 'Admin', ...values }),
    signIn: (u: Pick<StoredUser, 'clerkUserId'> | null) => {
      session = u === null ? null : u.clerkUserId;
    },
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    online: (hostId: string) => presence.heartbeat(hostId, now),
  };
}

export type MarketplaceWorld = ReturnType<typeof createMarketplaceWorld>;

/** Builds a JSON request for handler tests. */
export function jsonRequest(url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const params = <T extends Record<string, string>>(values: T) => ({ params: Promise.resolve(values) });
