import { z } from 'zod';
import { callTypeEnabled, discoveryGaps, type CallType, type DiscoveryGap } from '@/server/discovery/discovery-rules';
import type { DiscoveryStore } from '@/server/discovery/discovery-store';
import { findVisibleHost, requireCustomer, type DiscoveryDeps } from '@/server/discovery/discovery';
import { isInGoodStanding } from '@/server/hosts/host-access';
import type { PresenceService } from '@/server/presence/presence-service';
import { billingModeFor, snapshotPricing, type BillingMode, type PricingSnapshot } from '@/server/pricing/pricing-rules';
import type { PricingStore } from '@/server/pricing/pricing-store';
import { isQualified } from '@/server/qualification/qualification';
import type { QualificationStore } from '@/server/qualification/qualification-store';
import type { StoredUser } from '@/server/users/user-store';

/**
 * Whether a customer can start a call with a host right now, and how it would be billed
 * (`billingModeFor`: FREE_QUALIFICATION, FREE_HOST_MODE or PAID). It creates nothing and touches no
 * coins; for PAID calls the wallet module must still check the balance (`requiresBalanceCheck`).
 * The call-request API re-reads the host's billing preference inside the transaction that creates
 * the call, so the mode stored on the call is the one in force at that moment.
 */

export type CallIneligibleReason =
  | 'CUSTOMER_RESTRICTED'
  | 'SELF_CALL'
  | 'BLOCKED'
  | 'HOST_NOT_FOUND'
  | 'HOST_NOT_DISCOVERABLE'
  | 'MONETIZATION_SUSPENDED'
  /** Qualification is complete but monetization is not ACTIVE yet: no more free calls, no paid calls. */
  | 'HOST_AWAITING_MONETIZATION'
  | 'CALL_TYPE_DISABLED'
  | 'HOST_NOT_ACCEPTING_CALLS'
  | 'HOST_OFFLINE'
  | 'HOST_BUSY'
  | 'PRICING_NOT_CONFIGURED';

export type CallEligibility = {
  eligible: boolean;
  /** Every reason that applies, not only the first. Empty when eligible. */
  reasons: CallIneligibleReason[];
  /** Why the host is not discoverable, when `HOST_NOT_DISCOVERABLE` is a reason. */
  hostGaps: DiscoveryGap[];
  /** FREE_QUALIFICATION until the host's monetization is ACTIVE, then PAID or FREE_HOST_MODE. Null when the host does not exist. */
  billingMode: BillingMode | null;
  /** What the call would snapshot; null when the host does not exist or paid pricing is missing. */
  pricing: PricingSnapshot | null;
  requiresBalanceCheck: boolean;
};

export type CallEligibilityDeps = {
  discovery: DiscoveryStore;
  presence: PresenceService;
  pricing: PricingStore;
  /** When given, a host who completed qualification but is not monetized cannot receive calls. */
  qualification?: QualificationStore;
  now?: () => Date;
};

export async function evaluateCallEligibility(
  deps: CallEligibilityDeps,
  request: { customer: Pick<StoredUser, 'id' | 'status' | 'deletedAt'>; hostId: string; callType: CallType },
): Promise<CallEligibility> {
  const at = deps.now?.() ?? new Date();
  const reasons: CallIneligibleReason[] = [];
  if (!isInGoodStanding(request.customer)) reasons.push('CUSTOMER_RESTRICTED');

  const facts = (await deps.discovery.loadFacts([request.hostId])).get(request.hostId);
  if (facts === undefined) {
    return { eligible: false, reasons: [...reasons, 'HOST_NOT_FOUND'], hostGaps: [], billingMode: null, pricing: null, requiresBalanceCheck: false };
  }

  if (facts.userId === request.customer.id) reasons.push('SELF_CALL');
  else if (await deps.discovery.isBlockedBetween(request.customer.id, facts.userId)) reasons.push('BLOCKED');

  const gaps = discoveryGaps(facts);
  if (gaps.includes('MONETIZATION_SUSPENDED')) reasons.push('MONETIZATION_SUSPENDED');
  const hostGaps = gaps.filter((gap) => gap !== 'MONETIZATION_SUSPENDED');
  if (hostGaps.length > 0) reasons.push('HOST_NOT_DISCOVERABLE');

  if (!callTypeEnabled(facts.settings, request.callType)) reasons.push('CALL_TYPE_DISABLED');
  if (!facts.settings.acceptingCalls) reasons.push('HOST_NOT_ACCEPTING_CALLS');

  const presence = (await deps.presence.getMany([facts.hostId], at)).get(facts.hostId)!;
  if (presence.reserved) reasons.push('HOST_BUSY');
  else if (!presence.online) reasons.push('HOST_OFFLINE');

  const billingMode: BillingMode = billingModeFor(facts.monetizationStatus, facts.settings.acceptPaidCalls);
  if (billingMode === 'FREE_QUALIFICATION' && deps.qualification !== undefined) {
    const qualification = (await deps.qualification.findQualifications([facts.hostId])).get(facts.hostId) ?? null;
    if (isQualified(qualification)) reasons.push('HOST_AWAITING_MONETIZATION');
  }
  const version = await deps.pricing.findCurrent(at);
  if (billingMode === 'PAID' && version === null) reasons.push('PRICING_NOT_CONFIGURED');
  const pricing = billingMode === 'PAID' && version === null ? null : snapshotPricing(version, request.callType, billingMode);

  return {
    eligible: reasons.length === 0,
    reasons,
    hostGaps,
    billingMode,
    pricing,
    requiresBalanceCheck: billingMode === 'PAID',
  };
}

// ---------------------------------------------------------------------------
// Customer preflight: GET /api/hosts/:hostId/call-eligibility
// ---------------------------------------------------------------------------

export const callEligibilityQuerySchema = z.strictObject({ callType: z.enum(['AUDIO', 'VIDEO']) });

/**
 * The signed-in customer's eligibility to call a host they can see. Hosts they cannot see (not
 * discoverable, blocked) are 404, as everywhere else, so this never reveals a block or a private
 * status. Shows the rate in coins only, not commission or coin value.
 */
export async function getCallEligibility(deps: DiscoveryDeps, clerkUserId: string, hostId: string, callType: CallType) {
  const customer = await requireCustomer(deps, clerkUserId);
  const facts = await findVisibleHost(deps, customer, hostId);
  const result = await evaluateCallEligibility(deps, { customer, hostId: facts.hostId, callType });
  return {
    hostId: facts.hostId,
    callType,
    eligible: result.eligible,
    reasons: result.reasons,
    billingMode: result.billingMode,
    free: result.billingMode !== null && result.billingMode !== 'PAID',
    ratePerMinuteCoins: result.pricing === null ? null : Number(result.pricing.ratePerMinuteCoins),
    billingIntervalSeconds: result.pricing?.billingIntervalSec ?? null,
    requiresBalanceCheck: result.requiresBalanceCheck,
  };
}
