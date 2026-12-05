import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { standingGaps, type HostFacts } from '@/server/discovery/discovery-rules';
import { requireApprovedHost, requireHostApplicant } from '@/server/hosts/host-access';
import { billingModeFor } from '@/server/pricing/pricing-rules';
import type { AvailabilityDeps } from './availability';

/**
 * The host's "Accept paid calls" switch (HostAvailability.acceptPaidCalls), Free Mode when off.
 *
 *  - Only the signed-in host reads or changes their own setting; there is no host id in the URL.
 *  - It can be changed only while monetization is ACTIVE and the host is in good standing, so a
 *    newly monetized host always starts with it on (the column default) and a suspended host can
 *    neither receive paid calls nor change it.
 *  - It applies to new calls only. Each call stores its billing mode when it is created
 *    (`requestCall` reads this setting under a share lock), so turning it on or off never changes
 *    a call that already exists.
 */

export const callPreferencesUpdateSchema = z.strictObject({ acceptPaidCalls: z.boolean() });

export type CallPreferencesUpdate = z.output<typeof callPreferencesUpdateSchema>;

async function factsOf(deps: AvailabilityDeps, hostId: string): Promise<HostFacts> {
  const facts = (await deps.discovery.loadFacts([hostId])).get(hostId);
  if (facts === undefined) throw new Error(`Host ${hostId} has no facts`);
  return facts;
}

function view(facts: HostFacts) {
  const canChange = facts.monetizationStatus === 'ACTIVE' && standingGaps(facts).length === 0;
  return {
    acceptPaidCalls: facts.settings.acceptPaidCalls,
    monetizationStatus: facts.monetizationStatus,
    canChange,
    /** How new calls with this host are billed right now (a SUSPENDED host receives no calls at all). */
    newCallBillingMode: facts.monetizationStatus === 'SUSPENDED' ? null : billingModeFor(facts.monetizationStatus, facts.settings.acceptPaidCalls),
  };
}

/** The caller's own setting. Any host applicant (the app shows it disabled until monetization is ACTIVE). */
export async function getMyCallPreferences(deps: AvailabilityDeps, clerkUserId: string) {
  const { profile } = await requireHostApplicant(deps, clerkUserId);
  return view(await factsOf(deps, profile.id));
}

/**
 * Turns paid calls on or off for the caller's future calls. Serialized with call creation on the
 * settings row (this takes FOR NO KEY UPDATE; a call being created holds FOR SHARE).
 */
export async function updateMyCallPreferences(deps: AvailabilityDeps, clerkUserId: string, input: CallPreferencesUpdate) {
  const { profile } = await requireApprovedHost(deps, clerkUserId);
  await deps.callSettings.transaction(async (tx) => {
    const current = await tx.lockSettings(profile.id);
    const facts = await factsOf(deps, profile.id);
    const gaps = standingGaps(facts);
    if (gaps.length > 0) throw new ApiError(403, 'HOST_NOT_ELIGIBLE', 'Your host account cannot change call charging right now.', { gaps });
    if (facts.monetizationStatus !== 'ACTIVE') {
      throw new ApiError(403, 'MONETIZATION_NOT_ACTIVE', 'Paid calls become available once your monetization is active.', {
        monetizationStatus: facts.monetizationStatus,
      });
    }
    if (current.acceptPaidCalls === input.acceptPaidCalls) return;
    await tx.saveSettings(profile.id, { ...current, acceptPaidCalls: input.acceptPaidCalls });
    logger.info('Host changed paid-call preference', { hostId: profile.id, acceptPaidCalls: input.acceptPaidCalls });
  });
  return view(await factsOf(deps, profile.id));
}
