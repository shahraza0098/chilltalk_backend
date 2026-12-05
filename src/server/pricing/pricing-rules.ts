import { z } from 'zod';
import { decisionReasonInput } from '@/server/admin/decision-input';
import type { CallType } from '@/server/discovery/discovery-rules';
import type { MonetizationStatus } from '@/server/hosts/host-store';

/**
 * Pricing arithmetic and the snapshot contract. Everything is an integer: coins, paise, basis
 * points and seconds. Coins (what customers spend) and paise (what hosts earn) are never mixed
 * except through `coinValuePaise` in `splitIntervalCharge`.
 */

export const BPS_DENOMINATOR = 10_000;

export type PricingVersion = {
  id: string;
  version: number;
  audioCoinsPerMinute: number;
  videoCoinsPerMinute: number;
  /** INR value of one coin, in paise. */
  coinValuePaise: number;
  platformCommissionBps: number;
  billingIntervalSeconds: number;
  effectiveFrom: Date;
  /** User.id of the admin who created it. */
  createdBy: string;
  reason: string;
  createdAt: Date;
};

/**
 * How a call is billed, decided by the server when the call is created and kept for its whole life:
 *   FREE_QUALIFICATION  the host is not monetized yet: free, no earnings, counts toward qualification;
 *   FREE_HOST_MODE      monetized host with "Accept paid calls" off: free, no earnings, no qualification;
 *   PAID                monetized host accepting paid calls: billed from the pricing snapshot.
 */
export type BillingMode = 'FREE_QUALIFICATION' | 'PAID' | 'FREE_HOST_MODE';

/** The billing mode for a new call with a host. Callers refuse SUSPENDED hosts before this. */
export function billingModeFor(monetizationStatus: MonetizationStatus | null, acceptPaidCalls: boolean): BillingMode {
  if (monetizationStatus !== 'ACTIVE') return 'FREE_QUALIFICATION';
  return acceptPaidCalls ? 'PAID' : 'FREE_HOST_MODE';
}

/** Validation bounds. Wide on purpose: they stop typos and overflow, not business choices. */
export const PRICING_LIMITS = {
  coinsPerMinute: { min: 1, max: 100_000 },
  coinValuePaise: { min: 1, max: 100_000 },
  commissionBps: { min: 0, max: BPS_DENOMINATOR },
  billingIntervalSeconds: { min: 10, max: 600 },
  /** How far ahead a version may be scheduled. */
  maxScheduleDays: 90,
} as const;

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const createPricingSchema = z
  .strictObject({
    /** The highest version number the admin saw (0 when none exists); a stale value is refused. */
    expectedLatestVersion: z.number().int().min(0),
    audioCoinsPerMinute: int(PRICING_LIMITS.coinsPerMinute.min, PRICING_LIMITS.coinsPerMinute.max),
    videoCoinsPerMinute: int(PRICING_LIMITS.coinsPerMinute.min, PRICING_LIMITS.coinsPerMinute.max),
    coinValuePaise: int(PRICING_LIMITS.coinValuePaise.min, PRICING_LIMITS.coinValuePaise.max),
    platformCommissionBps: int(PRICING_LIMITS.commissionBps.min, PRICING_LIMITS.commissionBps.max),
    billingIntervalSeconds: int(PRICING_LIMITS.billingIntervalSeconds.min, PRICING_LIMITS.billingIntervalSeconds.max),
    /** When the version takes effect; defaults to now. */
    effectiveFrom: z.iso.datetime({ offset: true }).optional(),
    reason: decisionReasonInput,
  })
  .superRefine((input, ctx) => {
    for (const field of ['audioCoinsPerMinute', 'videoCoinsPerMinute'] as const) {
      if ((input[field] * input.billingIntervalSeconds) % 60 !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: 'The rate must divide into whole coins per billing interval (rate × interval must be a multiple of 60).',
        });
      }
    }
  });

export type CreatePricingInput = z.output<typeof createPricingSchema>;

export function ratePerMinute(version: Pick<PricingVersion, 'audioCoinsPerMinute' | 'videoCoinsPerMinute'>, callType: CallType): number {
  return callType === 'AUDIO' ? version.audioCoinsPerMinute : version.videoCoinsPerMinute;
}

export function hostShareBps(platformCommissionBps: number): number {
  return BPS_DENOMINATOR - platformCommissionBps;
}

/** Coins charged per started billing interval. Exact: refused versions are the only way to get a fraction. */
export function coinsPerInterval(ratePerMinuteCoins: bigint, billingIntervalSec: number): bigint {
  const numerator = ratePerMinuteCoins * BigInt(billingIntervalSec);
  if (numerator % BigInt(60) !== BigInt(0)) throw new Error('Rate does not divide into whole coins per interval');
  return numerator / BigInt(60);
}

/**
 * The prices a call keeps for its whole life: exactly the CallSession snapshot columns. Pricing
 * changes after the call is created never alter it.
 */
export type PricingSnapshot = {
  pricingVersionId: string | null;
  ratePerMinuteCoins: bigint;
  coinValuePaise: bigint;
  commissionBps: number;
  billingIntervalSec: number;
};

/** Billing interval recorded on free calls (both kinds) when no pricing exists (CallSession's column default); nothing is billed. */
const FREE_CALL_INTERVAL_SECONDS = 60;

export function snapshotPricing(version: PricingVersion | null, callType: CallType, billingMode: BillingMode): PricingSnapshot {
  if (billingMode !== 'PAID') {
    return {
      pricingVersionId: null,
      ratePerMinuteCoins: BigInt(0),
      coinValuePaise: BigInt(0),
      commissionBps: 0,
      billingIntervalSec: version?.billingIntervalSeconds ?? FREE_CALL_INTERVAL_SECONDS,
    };
  }
  if (version === null) throw new Error('Paid calls need a pricing version');
  return {
    pricingVersionId: version.id,
    ratePerMinuteCoins: BigInt(ratePerMinute(version, callType)),
    coinValuePaise: BigInt(version.coinValuePaise),
    commissionBps: version.platformCommissionBps,
    billingIntervalSec: version.billingIntervalSeconds,
  };
}

export type IntervalCharge = { coins: bigint; grossPaise: bigint; hostPaise: bigint; platformPaise: bigint };

/**
 * One billing interval of a paid call, from its snapshot. The host share is rounded down and the
 * platform takes the remainder, so host + platform always equals gross exactly.
 */
export function splitIntervalCharge(snapshot: PricingSnapshot): IntervalCharge {
  const coins = coinsPerInterval(snapshot.ratePerMinuteCoins, snapshot.billingIntervalSec);
  const grossPaise = coins * snapshot.coinValuePaise;
  const hostPaise = (grossPaise * BigInt(hostShareBps(snapshot.commissionBps))) / BigInt(BPS_DENOMINATOR);
  return { coins, grossPaise, hostPaise, platformPaise: grossPaise - hostPaise };
}
