import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import type { AdminAuditAction } from '@/server/admin/admin-audit';
import { decisionReasonInput, expectedVersionInput } from '@/server/admin/decision-input';
import { isInGoodStanding } from '@/server/hosts/host-access';
import { BIO_MIN_LENGTH, signProfileImage } from '@/server/hosts/host-profile';
import type { BucketStorage } from '@/server/storage/bucket-storage';
import type { HostVerificationStatus, StoredHostProfile } from '@/server/hosts/host-store';
import { isAtLeastAge, MIN_AGE_YEARS } from '@/server/users/user-profile';
import type { StoredUser } from '@/server/users/user-store';
import type { AdminAuditRecord, HostReviewDecision, HostReviewStore, ReviewApplicant, ReviewKyc } from './host-review-store';

/**
 * Admin review of host applications (HostProfile.verificationStatus / isApproved). Separate from
 * KYC review: approval requires the host's KYC to be APPROVED but never changes it, and never
 * touches monetization, qualification, earnings, payouts or wallets.
 *
 *   PENDING / UNDER_REVIEW --approve--> APPROVED
 *                          --reject---> REJECTED              (final: the host cannot reapply)
 *                          --request--> RESUBMISSION_REQUIRED (host corrects and resubmits -> PENDING)
 *   APPROVED / REJECTED / RESUBMISSION_REQUIRED --reopen--> UNDER_REVIEW (reverses a decision; decide again)
 *
 * Callers pass an administrator already authorized by `requireAdmin`. Decisions lock the profile,
 * require the version the admin reviewed, and write the decision with its AdminAuditLog entry in
 * one transaction.
 */

export type HostReviewDeps = AdminAccessDeps & { reviews: HostReviewStore; imageStorage: BucketStorage };

const HOST_STATUSES = ['NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED'] as const;
const REVIEWABLE: ReadonlySet<HostVerificationStatus> = new Set(['PENDING', 'UNDER_REVIEW']);
const ID = /^[a-z0-9]{1,64}$/;

const now = (deps: Pick<HostReviewDeps, 'now'>) => deps.now?.() ?? new Date();
const iso = (date: Date | null) => (date === null ? null : date.toISOString());

function applicationNotFound(): ApiError {
  return new ApiError(404, 'HOST_APPLICATION_NOT_FOUND', 'Host application not found.');
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export const hostListQuerySchema = z.strictObject({
  status: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '') return ['PENDING', 'UNDER_REVIEW'] as HostVerificationStatus[];
      if (value === 'ALL') return HOST_STATUSES.filter((s) => s !== 'NOT_SUBMITTED') as HostVerificationStatus[];
      const statuses = [...new Set(value.split(','))];
      if (statuses.some((s) => !(HOST_STATUSES as readonly string[]).includes(s))) {
        ctx.addIssue({ code: 'custom', message: `Unknown status. Use ALL or any of ${HOST_STATUSES.join(', ')}.` });
        return z.NEVER;
      }
      return statuses as HostVerificationStatus[];
    }),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['submittedAt', '-submittedAt']).default('submittedAt'),
  q: z.string().trim().min(1).max(100).optional(),
});

export const approveHostSchema = z.strictObject({ expectedVersion: expectedVersionInput, note: decisionReasonInput.optional() });
export const rejectHostSchema = z.strictObject({ expectedVersion: expectedVersionInput, reason: decisionReasonInput });
export const requestHostResubmissionSchema = z.strictObject({ expectedVersion: expectedVersionInput, reason: decisionReasonInput });
export const reopenHostSchema = z.strictObject({ expectedVersion: expectedVersionInput, reason: decisionReasonInput });

export type HostListQuery = z.output<typeof hostListQuerySchema>;
export type HostDecision =
  | { kind: 'approve'; input: z.output<typeof approveHostSchema> }
  | { kind: 'reject'; input: z.output<typeof rejectHostSchema> }
  | { kind: 'request-resubmission'; input: z.output<typeof requestHostResubmissionSchema> }
  | { kind: 'reopen'; input: z.output<typeof reopenHostSchema> };

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export type ApplicationGap = 'BIO' | 'LANGUAGES' | 'DATE_OF_BIRTH' | 'MINIMUM_AGE';

/** What an application still lacks before it can be approved. */
export function applicationGaps(profile: StoredHostProfile, applicant: Pick<ReviewApplicant, 'dateOfBirth'>, at: Date): ApplicationGap[] {
  const gaps: ApplicationGap[] = [];
  if (profile.bio === null || profile.bio.trim().length < BIO_MIN_LENGTH) gaps.push('BIO');
  if (profile.languages.length === 0) gaps.push('LANGUAGES');
  if (applicant.dateOfBirth === null) gaps.push('DATE_OF_BIRTH');
  else if (!isAtLeastAge(applicant.dateOfBirth, MIN_AGE_YEARS, at)) gaps.push('MINIMUM_AGE');
  return gaps;
}

function standing(applicant: ReviewApplicant | null): boolean {
  return applicant !== null && isInGoodStanding(applicant);
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

function toApplication(profile: StoredHostProfile) {
  return {
    hostId: profile.id,
    status: profile.verificationStatus,
    isApproved: profile.isApproved,
    version: profile.applicationVersion,
    submittedAt: iso(profile.applicationSubmittedAt),
    reviewedAt: iso(profile.applicationReviewedAt),
    reviewedBy: profile.applicationReviewedBy,
    decisionReason: profile.applicationDecisionReason,
  };
}

function toKycSummary(kyc: ReviewKyc | null) {
  if (kyc === null) return null;
  return {
    applicationId: kyc.id,
    status: kyc.status,
    submissionCount: kyc.submissionCount,
    submittedAt: iso(kyc.submittedAt),
    reviewedAt: iso(kyc.reviewedAt),
    decisionReason: kyc.decisionReason,
    requestedDocumentTypes: [...kyc.requestedDocumentTypes],
  };
}

function toHistory(record: AdminAuditRecord) {
  return {
    id: record.id,
    action: record.action,
    actorId: record.actorId,
    oldValues: record.oldValues ?? null,
    newValues: record.newValues ?? null,
    createdAt: record.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** Paginated review queue with the information needed to prioritize; no documents or links. */
export async function listHostApplications(deps: HostReviewDeps, _admin: StoredUser, query: HostListQuery) {
  return deps.reviews.transaction(async (tx) => {
    const hostIds = query.q === undefined ? undefined : await tx.searchHostIds(query.q, 200);
    const { rows, total } = await tx.listHosts({
      statuses: query.status,
      hostIds,
      sort: query.sort,
      limit: query.pageSize,
      offset: (query.page - 1) * query.pageSize,
    });
    const items = [];
    for (const profile of rows) {
      const applicant = await tx.findUser(profile.userId);
      const kyc = await tx.findKyc(profile.id);
      items.push({
        hostId: profile.id,
        userId: profile.userId,
        displayName: applicant?.name ?? null,
        status: profile.verificationStatus,
        version: profile.applicationVersion,
        submittedAt: iso(profile.applicationSubmittedAt),
        reviewedAt: iso(profile.applicationReviewedAt),
        accountStatus: applicant?.status ?? null,
        accountInGoodStanding: standing(applicant),
        kycStatus: kyc?.status ?? 'NOT_SUBMITTED',
      });
    }
    return { items, page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
  });
}

/**
 * One application with everything needed to review it. Identity documents are listed as metadata
 * only; the existing KYC endpoint (`kyc.documentsEndpoint`) issues their short-lived links, applying
 * the malware-scan rules and recording the access.
 */
export async function getHostApplication(deps: HostReviewDeps, admin: StoredUser, hostId: string) {
  if (!ID.test(hostId)) throw applicationNotFound();
  const at = now(deps);
  return deps.reviews.transaction(async (tx) => {
    const profile = await tx.findHost(hostId);
    if (profile === null || profile.verificationStatus === 'NOT_SUBMITTED') throw applicationNotFound();
    const applicant = await tx.findUser(profile.userId);
    const categories = await tx.listCategories(profile.id);
    const kyc = await tx.findKyc(profile.id);
    const documents = kyc === null ? [] : await tx.listKycDocuments(profile.id);
    const history = await tx.listReviewHistory(profile.id);

    const gaps = applicant === null ? (['DATE_OF_BIRTH'] as ApplicationGap[]) : applicationGaps(profile, applicant, at);
    const selfReview = profile.userId === admin.id;
    const reviewable = REVIEWABLE.has(profile.verificationStatus);
    const checks = {
      kycApproved: kyc?.status === 'APPROVED',
      accountInGoodStanding: standing(applicant),
      applicationComplete: gaps.length === 0,
      missing: gaps,
      selfReview,
    };
    return {
      application: toApplication(profile),
      applicant:
        applicant === null
          ? null
          : {
              userId: applicant.id,
              displayName: applicant.name,
              email: applicant.email,
              dateOfBirth: applicant.dateOfBirth ? applicant.dateOfBirth.toISOString().slice(0, 10) : null,
              ageVerified: applicant.ageVerifiedAt !== null,
              accountStatus: applicant.status,
              deleted: applicant.deletedAt !== null,
              memberSince: applicant.createdAt.toISOString(),
            },
      profile: {
        bio: profile.bio,
        profileImageUrl: await signProfileImage(deps.imageStorage, profile.profileImage),
        gender: profile.gender,
        languages: [...profile.languages],
        categories,
      },
      kyc:
        kyc === null
          ? null
          : {
              ...toKycSummary(kyc)!,
              documents: documents.map((d) => ({ id: d.id, documentType: d.documentType, status: d.status, scanStatus: d.scanStatus })),
              documentsEndpoint: `/api/admin/kyc/${kyc.id}`,
            },
      checks,
      canDecide: reviewable && !selfReview,
      canApprove: reviewable && !selfReview && checks.kycApproved && checks.accountInGoodStanding && checks.applicationComplete,
      history: history.map(toHistory),
    };
  });
}

const DECISION: Record<HostDecision['kind'], { status: HostReviewDecision['verificationStatus']; action: AdminAuditAction }> = {
  approve: { status: 'APPROVED', action: 'HOST_APPLICATION_APPROVED' },
  reject: { status: 'REJECTED', action: 'HOST_APPLICATION_REJECTED' },
  'request-resubmission': { status: 'RESUBMISSION_REQUIRED', action: 'HOST_APPLICATION_RESUBMISSION_REQUESTED' },
  reopen: { status: 'UNDER_REVIEW', action: 'HOST_APPLICATION_REOPENED' },
};

/** The statuses each decision may start from: decisions need a pending application; reopening needs a decided one. */
const ALLOWED_FROM: Record<HostDecision['kind'], ReadonlySet<HostVerificationStatus>> = {
  approve: REVIEWABLE,
  reject: REVIEWABLE,
  'request-resubmission': REVIEWABLE,
  reopen: new Set(['APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED']),
};

function approvalBlocked(reason: string, details: Record<string, unknown>): ApiError {
  const messages: Record<string, string> = {
    KYC_NOT_APPROVED: "The host's identity verification (KYC) must be approved first.",
    ACCOUNT_RESTRICTED: "The applicant's account is suspended, blocked or deleted.",
    APPLICATION_INCOMPLETE: 'The application is missing required information.',
  };
  return new ApiError(409, 'HOST_APPROVAL_BLOCKED', messages[reason] ?? 'The application cannot be approved.', { reason, ...details });
}

/**
 * Records an admin decision on a host application. The profile row is locked, so of two
 * concurrent decisions the second sees the first's outcome; `expectedVersion` makes it fail instead
 * of overwriting, and also refuses a decision on content the host changed after the admin loaded it.
 */
export async function decideHostApplication(deps: HostReviewDeps, admin: StoredUser, hostId: string, decision: HostDecision) {
  if (!ID.test(hostId)) throw applicationNotFound();
  const at = now(deps);
  const { status, action } = DECISION[decision.kind];

  return deps.reviews.transaction(async (tx) => {
    // Re-checked under lock: the role may have been revoked since the request began.
    const reviewer = await tx.lockUser(admin.id);
    if (reviewer === null || !isActiveAdmin(reviewer)) throw adminRequired();

    const profile = await tx.findHost(hostId, { lock: true });
    if (profile === null || profile.verificationStatus === 'NOT_SUBMITTED') throw applicationNotFound();
    if (profile.userId === admin.id) {
      throw new ApiError(403, 'HOST_SELF_REVIEW_FORBIDDEN', 'You cannot review your own host application.');
    }
    if (!ALLOWED_FROM[decision.kind].has(profile.verificationStatus)) {
      const message = decision.kind === 'reopen' ? 'Only a decided application can be reopened.' : 'This application is not awaiting review.';
      throw new ApiError(409, 'HOST_DECISION_CONFLICT', message, {
        status: profile.verificationStatus,
        currentVersion: profile.applicationVersion,
      });
    }
    if (profile.applicationVersion !== decision.input.expectedVersion) {
      throw new ApiError(409, 'HOST_DECISION_CONFLICT', 'This application changed since you loaded it. Reload and review again.', {
        status: profile.verificationStatus,
        currentVersion: profile.applicationVersion,
      });
    }

    if (decision.kind === 'approve') {
      const applicant = await tx.findUser(profile.userId);
      if (applicant === null || !isInGoodStanding(applicant)) {
        throw approvalBlocked('ACCOUNT_RESTRICTED', { accountStatus: applicant?.status ?? null });
      }
      const kyc = await tx.findKyc(profile.id);
      if (kyc?.status !== 'APPROVED') throw approvalBlocked('KYC_NOT_APPROVED', { kycStatus: kyc?.status ?? 'NOT_SUBMITTED' });
      const gaps = applicationGaps(profile, applicant, at);
      if (gaps.length > 0) throw approvalBlocked('APPLICATION_INCOMPLETE', { missing: gaps });
    }

    const reason = decision.kind === 'approve' ? (decision.input.note ?? null) : decision.input.reason;
    const updated = await tx.recordDecision(profile.id, {
      verificationStatus: status,
      isApproved: decision.kind === 'approve',
      applicationReviewedAt: at,
      applicationReviewedBy: admin.id,
      applicationDecisionReason: decision.kind === 'approve' ? null : reason,
      applicationVersion: profile.applicationVersion + 1,
    });
    if (decision.kind === 'reopen') {
      // A reopened (formerly approved) host is no longer public; pending profile changes lapse.
      await tx.supersedeOpenRevisions(profile.id, at);
    }
    await tx.appendAudit({
      actorId: admin.id,
      action,
      entityType: 'HostProfile',
      entityId: profile.id,
      oldValues: { status: profile.verificationStatus, isApproved: profile.isApproved, version: profile.applicationVersion },
      newValues: { status, isApproved: updated.isApproved, version: updated.applicationVersion, reason, applicantUserId: profile.userId },
    });
    logger.info('Host application decision recorded', { hostProfileId: profile.id, decision: status, adminUserId: admin.id });
    return toApplication(updated);
  });
}
