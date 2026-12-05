import { ApiError } from '@/lib/api/response';
import { isUniqueViolation } from '@/lib/db-errors';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import type { StoredUser } from '@/server/users/user-store';
import { hostShareBps, PRICING_LIMITS, type CreatePricingInput, type PricingVersion } from './pricing-rules';
import type { PricingStore } from './pricing-store';

/**
 * Global, admin-controlled pricing (docs/adr/0003-versioned-global-pricing.md). Customers see the
 * rates in coins; admins see the full version including commission and coin value. Each change is
 * a new version, written with its AdminAuditLog entry in one transaction.
 */

export type PricingDeps = { pricing: PricingStore; now?: () => Date };

const HISTORY_LIMIT = 50;
/** Clock skew tolerated for an `effectiveFrom` that is meant to be "now". */
const SCHEDULE_SKEW_MS = 60 * 1000;

const now = (deps: Pick<PricingDeps, 'now'>) => deps.now?.() ?? new Date();

function conflict(message: string, details: Record<string, unknown>): ApiError {
  return new ApiError(409, 'PRICING_CONFLICT', message, details);
}

export function toAdminPricing(version: PricingVersion) {
  return {
    id: version.id,
    version: version.version,
    audioCoinsPerMinute: version.audioCoinsPerMinute,
    videoCoinsPerMinute: version.videoCoinsPerMinute,
    coinValuePaise: version.coinValuePaise,
    platformCommissionBps: version.platformCommissionBps,
    hostShareBps: hostShareBps(version.platformCommissionBps),
    billingIntervalSeconds: version.billingIntervalSeconds,
    effectiveFrom: version.effectiveFrom.toISOString(),
    createdBy: version.createdBy,
    reason: version.reason,
    createdAt: version.createdAt.toISOString(),
  };
}

/** What customers may see: rates in coins and the billing interval. No commission or coin value. */
export function toPublicPricing(version: PricingVersion | null) {
  if (version === null) return { configured: false as const };
  return {
    configured: true as const,
    version: version.version,
    audioCoinsPerMinute: version.audioCoinsPerMinute,
    videoCoinsPerMinute: version.videoCoinsPerMinute,
    billingIntervalSeconds: version.billingIntervalSeconds,
    effectiveFrom: version.effectiveFrom.toISOString(),
  };
}

export async function getPublicPricing(deps: PricingDeps) {
  return toPublicPricing(await deps.pricing.findCurrent(now(deps)));
}

/** Current version, versions scheduled for later, and recent history (newest first). */
export async function getAdminPricing(deps: PricingDeps) {
  const at = now(deps);
  const current = await deps.pricing.findCurrent(at);
  const versions = await deps.pricing.listVersions(HISTORY_LIMIT);
  return {
    current: current === null ? null : toAdminPricing(current),
    scheduled: versions.filter((v) => v.effectiveFrom > at).map(toAdminPricing),
    latestVersion: versions[0]?.version ?? 0,
    history: versions.map(toAdminPricing),
  };
}

/**
 * Creates the next pricing version. `expectedLatestVersion` must match the highest existing version,
 * so two admins editing at once cannot silently overwrite each other; the unique `version` column
 * backs that up under concurrency. Versions only move forward in time: a new version cannot take
 * effect before the latest one, or in the past.
 */
export async function createPricingVersion(deps: PricingDeps, admin: StoredUser, input: CreatePricingInput) {
  const at = now(deps);
  const requested = input.effectiveFrom === undefined ? at : new Date(input.effectiveFrom);
  if (requested.getTime() < at.getTime() - SCHEDULE_SKEW_MS) {
    throw new ApiError(422, 'VALIDATION_FAILED', 'Pricing cannot take effect in the past.', { fieldErrors: { effectiveFrom: ['Must not be in the past.'] } });
  }
  if (requested.getTime() > at.getTime() + PRICING_LIMITS.maxScheduleDays * 86_400_000) {
    throw new ApiError(422, 'VALIDATION_FAILED', `Pricing can be scheduled at most ${PRICING_LIMITS.maxScheduleDays} days ahead.`, {
      fieldErrors: { effectiveFrom: [`Must be within ${PRICING_LIMITS.maxScheduleDays} days.`] },
    });
  }
  const effectiveFrom = requested < at ? at : requested;

  try {
    return await deps.pricing.transaction(async (tx) => {
      // Re-checked under lock: the role may have been revoked since the request began.
      const actor = await tx.lockUser(admin.id);
      if (actor === null || !isActiveAdmin(actor)) throw adminRequired();

      const latest = await tx.findLatest();
      const latestVersion = latest?.version ?? 0;
      if (latestVersion !== input.expectedLatestVersion) {
        throw conflict('Pricing changed since you loaded it. Reload and try again.', { latestVersion });
      }
      if (latest !== null && effectiveFrom < latest.effectiveFrom) {
        throw conflict('A new version cannot take effect before the latest scheduled version.', {
          latestVersion,
          latestEffectiveFrom: latest.effectiveFrom.toISOString(),
        });
      }
      const created = await tx.insert({
        version: latestVersion + 1,
        audioCoinsPerMinute: input.audioCoinsPerMinute,
        videoCoinsPerMinute: input.videoCoinsPerMinute,
        coinValuePaise: input.coinValuePaise,
        platformCommissionBps: input.platformCommissionBps,
        billingIntervalSeconds: input.billingIntervalSeconds,
        effectiveFrom,
        createdBy: admin.id,
        reason: input.reason,
      });
      const summary = (v: PricingVersion) => ({
        version: v.version,
        audioCoinsPerMinute: v.audioCoinsPerMinute,
        videoCoinsPerMinute: v.videoCoinsPerMinute,
        coinValuePaise: v.coinValuePaise,
        platformCommissionBps: v.platformCommissionBps,
        billingIntervalSeconds: v.billingIntervalSeconds,
        effectiveFrom: v.effectiveFrom.toISOString(),
      });
      await tx.appendAudit({
        actorId: admin.id,
        action: 'PRICING_UPDATED',
        entityType: 'PricingVersion',
        entityId: created.id,
        oldValues: latest === null ? null : summary(latest),
        newValues: { ...summary(created), reason: input.reason },
      });
      logger.info('Pricing version created', { pricingVersion: created.version, adminUserId: admin.id });
      return toAdminPricing(created);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('Another pricing change was saved at the same time. Reload and try again.', {});
    }
    throw error;
  }
}
