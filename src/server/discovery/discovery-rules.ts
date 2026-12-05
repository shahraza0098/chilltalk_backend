import { isInGoodStanding } from '@/server/hosts/host-access';
import { BIO_MIN_LENGTH } from '@/server/hosts/host-profile';
import type { HostVerificationStatus, MonetizationStatus } from '@/server/hosts/host-store';
import type { KycStatus } from '@/server/kyc/kyc-store';
import type { UserStatus } from '@/server/users/user-store';

/**
 * The public visibility rule for hosts: who may appear in discovery, have a public profile and
 * receive calls. This is the canonical definition. The Postgres discovery query applies the same
 * predicate in SQL (see docs/adr/0006-discovery-query.md); change both together.
 */

/**
 * The host's own call settings (HostAvailability). Hosts without a row get the defaults.
 * `acceptPaidCalls` ("Accept paid calls") only matters once monetization is ACTIVE: off makes the
 * host's new calls free (FREE_HOST_MODE).
 */
export type HostCallSettings = { acceptingCalls: boolean; audioEnabled: boolean; videoEnabled: boolean; acceptPaidCalls: boolean };

export const DEFAULT_CALL_SETTINGS: HostCallSettings = { acceptingCalls: false, audioEnabled: true, videoEnabled: true, acceptPaidCalls: true };

/** Everything the visibility, availability and eligibility rules need about one host. */
export type HostFacts = {
  hostId: string;
  userId: string;
  displayName: string;
  ownerStatus: UserStatus;
  ownerDeletedAt: Date | null;
  verificationStatus: HostVerificationStatus;
  isApproved: boolean;
  /** When the application was approved (HostProfile.applicationReviewedAt). */
  approvedAt: Date | null;
  /** HostKycApplication.status; null when the host never started KYC. */
  kycStatus: KycStatus | null;
  discoveryHiddenAt: Date | null;
  /** Published content only. */
  bio: string | null;
  languages: readonly string[];
  profileImage: string | null;
  monetizationStatus: MonetizationStatus | null;
  settings: HostCallSettings;
};

/** Conditions a host must meet to be a host in good standing at all (discovery, calls, monetization). */
export type StandingGap = 'APPLICATION_NOT_APPROVED' | 'KYC_NOT_APPROVED' | 'ACCOUNT_RESTRICTED' | 'REMOVED_BY_ADMIN';

/** Everything that keeps a host out of discovery. */
export type DiscoveryGap = StandingGap | 'BIO_MISSING' | 'LANGUAGES_MISSING' | 'PHOTO_MISSING' | 'MONETIZATION_SUSPENDED';

export function standingGaps(facts: HostFacts): StandingGap[] {
  const gaps: StandingGap[] = [];
  if (facts.verificationStatus !== 'APPROVED' || !facts.isApproved) gaps.push('APPLICATION_NOT_APPROVED');
  if (facts.kycStatus !== 'APPROVED') gaps.push('KYC_NOT_APPROVED');
  if (!isInGoodStanding({ status: facts.ownerStatus, deletedAt: facts.ownerDeletedAt })) gaps.push('ACCOUNT_RESTRICTED');
  if (facts.discoveryHiddenAt !== null) gaps.push('REMOVED_BY_ADMIN');
  return gaps;
}

export function discoveryGaps(facts: HostFacts): DiscoveryGap[] {
  const gaps: DiscoveryGap[] = standingGaps(facts);
  if (facts.bio === null || facts.bio.trim().length < BIO_MIN_LENGTH) gaps.push('BIO_MISSING');
  if (facts.languages.length === 0) gaps.push('LANGUAGES_MISSING');
  if (facts.profileImage === null) gaps.push('PHOTO_MISSING');
  if (facts.monetizationStatus === 'SUSPENDED') gaps.push('MONETIZATION_SUSPENDED');
  return gaps;
}

export function isDiscoverable(facts: HostFacts): boolean {
  return discoveryGaps(facts).length === 0;
}

export type CallType = 'AUDIO' | 'VIDEO';

export function callTypeEnabled(settings: Pick<HostCallSettings, 'audioEnabled' | 'videoEnabled'>, callType: CallType): boolean {
  return callType === 'AUDIO' ? settings.audioEnabled : settings.videoEnabled;
}
