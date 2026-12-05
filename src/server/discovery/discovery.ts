import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import { decisionReasonInput } from '@/server/admin/decision-input';
import { accountRestricted, isInGoodStanding } from '@/server/hosts/host-access';
import { signProfileImages } from '@/server/hosts/host-profile';
import type { HostCategoryRef } from '@/server/hosts/host-store';
import { computeAvailability, type HostAvailability } from '@/server/presence/availability';
import type { HostPresenceState, PresenceService } from '@/server/presence/presence-service';
import type { PricingVersion } from '@/server/pricing/pricing-rules';
import type { PricingStore } from '@/server/pricing/pricing-store';
import type { BucketStorage } from '@/server/storage/bucket-storage';
import { getOrProvisionUser, type UserProfileDeps } from '@/server/users/user-profile';
import type { StoredUser } from '@/server/users/user-store';
import { isDiscoverable, type HostFacts } from './discovery-rules';
import type { DiscoveryStore } from './discovery-store';

/**
 * Customer-facing host discovery and the admin control that removes a host from it. Only hosts
 * that pass the visibility rule (`discovery-rules.ts`) are returned, with published content only
 * and no private fields: no email, phone, date of birth, KYC data, account or application status,
 * user ids or admin history.
 */

export type DiscoveryDeps = UserProfileDeps & {
  discovery: DiscoveryStore;
  presence: PresenceService;
  pricing: PricingStore;
  imageStorage: BucketStorage;
  now?: () => Date;
};

export const MAX_PAGE_SIZE = 50;
export const MAX_PAGE = 100;
/** Upper bound on online hosts considered by `available=true`; beyond it, use the Redis presence adapter. */
export const MAX_ONLINE_CANDIDATES = 5000;

const ID = /^[a-z0-9]{1,64}$/;

const now = (deps: Pick<DiscoveryDeps, 'now'>) => deps.now?.() ?? new Date();

export function hostNotFound(): ApiError {
  return new ApiError(404, 'HOST_NOT_FOUND', 'Host not found.');
}

/** The signed-in caller as a customer in good standing. Restricted accounts cannot browse or call. */
export async function requireCustomer(deps: UserProfileDeps, clerkUserId: string): Promise<StoredUser> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  if (!isInGoodStanding(user)) throw accountRestricted();
  return user;
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export const discoveryQuerySchema = z.strictObject({
  q: z
    .string()
    .transform((value) => value.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(50))
    .optional()
    .transform((value) => (value === '' ? undefined : value)),
  category: z.string().regex(/^[a-z0-9-]{1,64}$/, 'Invalid category.').optional(),
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-(?:[A-Za-z]{2}|\d{3}))?$/, 'Use language codes such as "en" or "hi-IN".')
    .transform((tag) => Intl.getCanonicalLocales(tag)[0] ?? tag)
    .optional(),
  callType: z.enum(['AUDIO', 'VIDEO']).optional(),
  available: z.enum(['true', 'false']).optional(),
  sort: z.enum(['newest', 'name']).default('newest'),
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

export type DiscoveryQuery = z.output<typeof discoveryQuerySchema>;

export const hideHostSchema = z.strictObject({ reason: decisionReasonInput });
export const restoreHostSchema = z.strictObject({ reason: decisionReasonInput });

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** How calls with this host are billed, and at what rates. */
export function publicPricingFor(facts: HostFacts, pricing: PricingVersion | null) {
  if (facts.monetizationStatus !== 'ACTIVE') {
    return { billingMode: 'FREE_QUALIFICATION' as const, audioCoinsPerMinute: 0, videoCoinsPerMinute: 0 };
  }
  if (!facts.settings.acceptPaidCalls) {
    return { billingMode: 'FREE_HOST_MODE' as const, audioCoinsPerMinute: 0, videoCoinsPerMinute: 0 };
  }
  return {
    billingMode: 'PAID' as const,
    audioCoinsPerMinute: pricing?.audioCoinsPerMinute ?? null,
    videoCoinsPerMinute: pricing?.videoCoinsPerMinute ?? null,
  };
}

function publicAvailability(availability: HostAvailability) {
  return {
    state: availability.state,
    available: availability.available,
    audio: availability.audioEnabled,
    video: availability.videoEnabled,
  };
}

function toPublicHost(
  facts: HostFacts,
  categories: HostCategoryRef[],
  presence: HostPresenceState,
  pricing: PricingVersion | null,
  photoUrl: string | null,
) {
  return {
    hostId: facts.hostId,
    displayName: facts.displayName,
    bio: facts.bio,
    profileImageUrl: photoUrl,
    languages: [...facts.languages],
    categories: categories.map(({ id, name, slug }) => ({ id, name, slug })),
    availability: publicAvailability(computeAvailability(facts, presence)),
    pricing: publicPricingFor(facts, pricing),
  };
}

export type PublicHost = ReturnType<typeof toPublicHost>;

async function present(deps: DiscoveryDeps, hostIds: string[], facts: Map<string, HostFacts>): Promise<PublicHost[]> {
  const at = now(deps);
  const visible = hostIds.map((id) => facts.get(id)).filter((f): f is HostFacts => f !== undefined && isDiscoverable(f));
  const ids = visible.map((f) => f.hostId);
  const categories = await deps.discovery.listActiveCategories(ids);
  const presence = await deps.presence.getMany(ids, at);
  const pricing = await deps.pricing.findCurrent(at);
  const photos = await signProfileImages(deps.imageStorage, visible.map((f) => f.profileImage));
  return visible.map((f) =>
    toPublicHost(f, categories.get(f.hostId) ?? [], presence.get(f.hostId)!, pricing, f.profileImage === null ? null : (photos.get(f.profileImage) ?? null)),
  );
}

// ---------------------------------------------------------------------------
// Customer operations
// ---------------------------------------------------------------------------

/**
 * Searches discoverable hosts. `available=true` narrows to hosts online, not busy and accepting
 * calls (of `callType`, when given). Pages are bounded; sorting is a closed set.
 */
export async function searchHosts(deps: DiscoveryDeps, clerkUserId: string, query: DiscoveryQuery) {
  const viewer = await requireCustomer(deps, clerkUserId);
  const onlyAvailable = query.available === 'true';
  const hostIds = onlyAvailable ? await deps.presence.listOnlineUnreservedHostIds(now(deps), MAX_ONLINE_CANDIDATES) : undefined;
  const page = await deps.discovery.search({
    viewerUserId: viewer.id,
    q: query.q,
    categorySlug: query.category,
    language: query.language,
    callType: query.callType,
    hostIds,
    acceptingCallsOnly: onlyAvailable,
    sort: query.sort,
    limit: query.pageSize,
    offset: (query.page - 1) * query.pageSize,
  });
  const items = await present(deps, page.hostIds, await deps.discovery.loadFacts(page.hostIds));
  return {
    items: onlyAvailable ? items.filter((item) => item.availability.available) : items,
    page: query.page,
    pageSize: query.pageSize,
    total: page.total,
    totalPages: Math.ceil(page.total / query.pageSize),
  };
}

/** Loads a host the viewer may see, or throws 404 (also for hosts in a block relationship with the viewer). */
export async function findVisibleHost(deps: DiscoveryDeps, viewer: StoredUser, hostId: string): Promise<HostFacts> {
  if (!ID.test(hostId)) throw hostNotFound();
  const facts = (await deps.discovery.loadFacts([hostId])).get(hostId);
  if (facts === undefined || !isDiscoverable(facts)) throw hostNotFound();
  if (facts.userId !== viewer.id && (await deps.discovery.isBlockedBetween(viewer.id, facts.userId))) throw hostNotFound();
  return facts;
}

export async function getPublicHost(deps: DiscoveryDeps, clerkUserId: string, hostId: string): Promise<PublicHost> {
  const viewer = await requireCustomer(deps, clerkUserId);
  const facts = await findVisibleHost(deps, viewer, hostId);
  const [host] = await present(deps, [facts.hostId], new Map([[facts.hostId, facts]]));
  if (host === undefined) throw hostNotFound();
  return host;
}

export async function getPublicAvailability(deps: DiscoveryDeps, clerkUserId: string, hostId: string) {
  const viewer = await requireCustomer(deps, clerkUserId);
  const facts = await findVisibleHost(deps, viewer, hostId);
  const presence = (await deps.presence.getMany([facts.hostId], now(deps))).get(facts.hostId)!;
  return { hostId: facts.hostId, ...publicAvailability(computeAvailability(facts, presence)) };
}

// ---------------------------------------------------------------------------
// Admin: removal from discovery
// ---------------------------------------------------------------------------

export type DiscoveryAdminDeps = { discovery: DiscoveryStore; now?: () => Date };

/**
 * Removes a host from discovery, which also stops them receiving calls (availability DISABLED), or
 * restores them. Independent of the application, KYC and monetization statuses. Audited.
 */
export async function setHostHidden(
  deps: DiscoveryAdminDeps,
  admin: StoredUser,
  hostId: string,
  hidden: boolean,
  reason: string,
) {
  if (!ID.test(hostId)) throw hostNotFound();
  const at = now(deps);
  return deps.discovery.transaction(async (tx) => {
    const actor = await tx.lockUser(admin.id);
    if (actor === null || !isActiveAdmin(actor)) throw adminRequired();
    const host = await tx.lockHost(hostId);
    if (host === null) throw hostNotFound();
    if (host.userId === admin.id) {
      throw new ApiError(403, 'HOST_SELF_REVIEW_FORBIDDEN', 'You cannot moderate your own host profile.');
    }
    const isHidden = host.discoveryHiddenAt !== null;
    if (isHidden === hidden) {
      throw new ApiError(409, 'DISCOVERY_CONFLICT', hidden ? 'This host is already removed from discovery.' : 'This host is not removed from discovery.');
    }
    const values = hidden
      ? { discoveryHiddenAt: at, discoveryHiddenBy: admin.id, discoveryHiddenReason: reason }
      : { discoveryHiddenAt: null, discoveryHiddenBy: null, discoveryHiddenReason: null };
    await tx.setDiscoveryHidden(host.id, values);
    await tx.appendAudit({
      actorId: admin.id,
      action: hidden ? 'HOST_DISCOVERY_HIDDEN' : 'HOST_DISCOVERY_RESTORED',
      entityType: 'HostProfile',
      entityId: host.id,
      oldValues: { hidden: isHidden, reason: host.discoveryHiddenReason },
      newValues: { hidden, reason, hostUserId: host.userId },
    });
    logger.info('Host discovery visibility changed', { hostProfileId: host.id, hidden, adminUserId: admin.id });
    return { hostId: host.id, hidden, hiddenAt: hidden ? at.toISOString() : null, reason: hidden ? reason : null };
  });
}
