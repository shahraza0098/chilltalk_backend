import { requireClerkSession, requireClerkUserId } from '@/lib/auth';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { createDiscoveryAdminHandlers, createDiscoveryHandlers } from '@/server/discovery/discovery-handlers';
import { prismaDiscoveryStore } from '@/server/discovery/discovery-store';
import { prismaHostStore } from '@/server/hosts/host-store';
import { PROFILE_IMAGE_BUCKET } from '@/server/hosts/profile-images';
import { createAdminMonetizationHandlers, createHostMonetizationHandlers } from '@/server/monetization/monetization-handlers';
import { prismaMonetizationStore } from '@/server/monetization/monetization-store';
import { createAvailabilityHandlers } from '@/server/presence/availability-handlers';
import { prismaCallSettingsStore } from '@/server/presence/call-settings-store';
import { presenceFromEnv } from '@/server/presence/presence-config';
import { createAdminPricingHandlers, createPricingHandlers } from '@/server/pricing/pricing-handlers';
import { prismaPricingStore } from '@/server/pricing/pricing-store';
import { prismaQualificationStore } from '@/server/qualification/qualification-store';
import { createSupabaseBucketStorage } from '@/server/storage/bucket-storage';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';

/**
 * Production wiring for discovery, availability, pricing, call eligibility, qualification and
 * monetization (Steps 9–13). Route files re-export these handlers.
 */
const deps = {
  store: prismaUserStore,
  clerk: clerkUserGateway,
  hosts: prismaHostStore,
  discovery: prismaDiscoveryStore,
  presence: presenceFromEnv(),
  callSettings: prismaCallSettingsStore,
  pricing: prismaPricingStore,
  qualification: prismaQualificationStore,
  monetization: prismaMonetizationStore,
  imageStorage: createSupabaseBucketStorage(PROFILE_IMAGE_BUCKET),
  requireClerkUserId,
};

const adminDeps = { ...deps, audit: prismaAdminAuditStore, requireSession: requireClerkSession };

export const discoveryHandlers = createDiscoveryHandlers(deps);
export const discoveryAdminHandlers = createDiscoveryAdminHandlers(adminDeps);
export const availabilityHandlers = createAvailabilityHandlers(deps);
export const pricingHandlers = createPricingHandlers(deps);
export const adminPricingHandlers = createAdminPricingHandlers(adminDeps);
export const hostMonetizationHandlers = createHostMonetizationHandlers(deps);
export const adminMonetizationHandlers = createAdminMonetizationHandlers(adminDeps);
