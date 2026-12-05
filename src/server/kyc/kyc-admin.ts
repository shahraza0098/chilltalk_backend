import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import { decisionReasonInput, expectedVersionInput } from '@/server/admin/decision-input';
import type { StoredUser } from '@/server/users/user-store';
import { KYC_DOCUMENT_TYPE_NAMES } from './kyc-documents';
import { toKycDocumentResponse, withStorage, type KycDeps, type KycDocumentResponse } from './kyc-host';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from './kyc-storage';
import type { KycAuditAction, KycStatus, StoredKycApplication, StoredKycAuditEvent } from './kyc-store';

/**
 * Admin review of host KYC. Callers pass an administrator already authorized by `requireAdmin`
 * (verified session, database role and good standing). Decisions lock the application row, require the version the
 * admin reviewed, and write the decision and its audit event in one transaction. KYC decisions
 * never touch the host application (`HostProfile`), monetization, earnings or payouts.
 */

const KYC_STATUSES = ['NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED'] as const;
const REVIEWABLE: ReadonlySet<KycStatus> = new Set(['PENDING', 'UNDER_REVIEW']);
const ID = /^[a-z0-9]{1,64}$/;

const now = (deps: Pick<KycDeps, 'now'>) => deps.now?.() ?? new Date();
const iso = (date: Date | null) => (date === null ? null : date.toISOString());

function applicationNotFound(): ApiError {
  return new ApiError(404, 'KYC_APPLICATION_NOT_FOUND', 'KYC application not found.');
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export const listQuerySchema = z.strictObject({
  status: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '') return ['PENDING', 'UNDER_REVIEW'] as KycStatus[];
      if (value === 'ALL') return [...KYC_STATUSES];
      const statuses = [...new Set(value.split(','))];
      const unknown = statuses.filter((s) => !(KYC_STATUSES as readonly string[]).includes(s));
      if (unknown.length > 0) {
        ctx.addIssue({ code: 'custom', message: `Unknown status. Use ALL or any of ${KYC_STATUSES.join(', ')}.` });
        return z.NEVER;
      }
      return statuses as KycStatus[];
    }),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['submittedAt', '-submittedAt']).default('submittedAt'),
  q: z.string().trim().min(1).max(100).optional(),
});

const reasonInput = decisionReasonInput;
const expectedVersion = expectedVersionInput;

export const approveSchema = z.strictObject({ expectedVersion, note: reasonInput.optional() });
export const rejectSchema = z.strictObject({ expectedVersion, reason: reasonInput });
export const requestResubmissionSchema = z.strictObject({
  expectedVersion,
  reason: reasonInput,
  documentTypes: z
    .array(z.enum(KYC_DOCUMENT_TYPE_NAMES))
    .min(1)
    .max(KYC_DOCUMENT_TYPE_NAMES.length)
    .transform((types) => [...new Set(types)])
    .optional(),
});

export const reopenSchema = z.strictObject({ expectedVersion, reason: reasonInput });

export type KycListQuery = z.output<typeof listQuerySchema>;
export type KycDecision =
  | { kind: 'approve'; input: z.output<typeof approveSchema> }
  | { kind: 'reject'; input: z.output<typeof rejectSchema> }
  | { kind: 'request-resubmission'; input: z.output<typeof requestResubmissionSchema> }
  | { kind: 'reopen'; input: z.output<typeof reopenSchema> };

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export type AdminKycApplicationSummary = {
  id: string;
  status: KycStatus;
  version: number;
  submissionCount: number;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  decisionReason: string | null;
  requestedDocumentTypes: string[];
};

function toSummary(application: StoredKycApplication): AdminKycApplicationSummary {
  return {
    id: application.id,
    status: application.status,
    version: application.version,
    submissionCount: application.submissionCount,
    submittedAt: iso(application.submittedAt),
    reviewedAt: iso(application.reviewedAt),
    reviewedBy: application.reviewedBy,
    decisionReason: application.decisionReason,
    requestedDocumentTypes: [...application.requestedDocumentTypes],
  };
}

function toHistory(event: StoredKycAuditEvent) {
  return {
    id: event.id,
    action: event.action,
    actorRole: event.actorRole,
    actorUserId: event.actorUserId,
    documentId: event.documentId,
    reason: event.reason,
    metadata: event.metadata,
    createdAt: event.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** Paginated application queue with limited metadata; no document contents or links. */
export async function listKycApplications(deps: KycDeps, _admin: StoredUser, query: KycListQuery) {
  return deps.kyc.transaction(async (tx) => {
    let hostIds: string[] | undefined;
    let id: string | undefined;
    if (query.q !== undefined) {
      // A term naming an existing application or host profile filters to it; anything else is a name search.
      const namesRecord =
        ID.test(query.q) && ((await tx.findApplication(query.q)) !== null || (await tx.findApplicationByHost(query.q)) !== null);
      if (namesRecord) id = query.q;
      else hostIds = await tx.findHostIdsByOwnerName(query.q, 200);
    }
    const { rows, total } = await tx.listApplications({
      statuses: query.status,
      hostIds,
      id,
      sort: query.sort,
      limit: query.pageSize,
      offset: (query.page - 1) * query.pageSize,
    });
    const items = [];
    for (const application of rows) {
      const profile = await tx.findHostProfile(application.hostId);
      const owner = profile === null ? null : await tx.findUser(profile.userId);
      const documents = await tx.listDocuments(application.hostId);
      items.push({
        ...toSummary(application),
        hostProfileId: application.hostId,
        displayName: owner?.name ?? null,
        documentCount: documents.length,
      });
    }
    return { items, page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
  });
}

/**
 * One application with host details, every document (including superseded ones) and the full
 * history. Current documents carry short-lived signed download links, issued only after admin
 * authorization succeeds; the access is itself recorded in the audit trail.
 */
export async function getKycApplication(deps: KycDeps, admin: StoredUser, applicationId: string) {
  if (!ID.test(applicationId)) throw applicationNotFound();
  const loaded = await deps.kyc.transaction(async (tx) => {
    const application = await tx.findApplication(applicationId);
    if (application === null) throw applicationNotFound();
    const profile = await tx.findHostProfile(application.hostId);
    if (profile === null) throw applicationNotFound();
    const owner = await tx.findUser(profile.userId);
    const documents = await tx.listDocuments(application.hostId, { includeSuperseded: true });
    const current = documents.filter((d) => d.supersededAt === null);
    const linkable = current.filter((d) => d.scanStatus === 'CLEAN');
    await tx.appendAudit({
      applicationId: application.id,
      actorUserId: admin.id,
      actorRole: 'ADMIN',
      action: 'DOCUMENTS_ACCESSED',
      metadata: { documentCount: current.length, linkedDocumentCount: linkable.length, withheldDocumentCount: current.length - linkable.length },
    });
    const history = await tx.listAudit(application.id);
    return { application, profile, owner, documents, history };
  });

  const expiresAt = new Date(now(deps).getTime() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString();
  const documents: Array<
    KycDocumentResponse & {
      documentHash: string | null;
      supersededAt: string | null;
      reviewedBy: string | null;
      scannedAt: string | null;
      scanEngine: string | null;
      /** Signature name when INFECTED, failure code when SCAN_FAILED. */
      scanDetail: string | null;
      downloadUrl: string | null;
      downloadUrlExpiresAt: string | null;
    }
  > = [];
  for (const document of loaded.documents) {
    // Links only for current documents that passed the malware scan; never for unscanned,
    // infected or failed-scan files.
    const downloadUrl =
      document.supersededAt === null && document.scanStatus === 'CLEAN'
        ? await withStorage(() => deps.storage.createDownloadUrl(document.storageKey, SIGNED_DOWNLOAD_URL_TTL_SECONDS))
        : null;
    documents.push({
      ...toKycDocumentResponse(document),
      documentHash: document.documentHash,
      supersededAt: iso(document.supersededAt),
      reviewedBy: document.reviewedBy,
      scannedAt: iso(document.scannedAt),
      scanEngine: document.scanEngine,
      scanDetail: document.scanDetail,
      downloadUrl,
      downloadUrlExpiresAt: downloadUrl === null ? null : expiresAt,
    });
  }

  const { application, profile, owner, history } = loaded;
  return {
    application: toSummary(application),
    host: {
      hostProfileId: profile.id,
      userId: profile.userId,
      displayName: owner?.name ?? null,
      dateOfBirth: owner?.dateOfBirth ? owner.dateOfBirth.toISOString().slice(0, 10) : null,
      accountStatus: owner?.status ?? null,
      hostApplicationStatus: profile.verificationStatus,
    },
    canDecide: REVIEWABLE.has(application.status) && profile.userId !== admin.id,
    canApprove:
      REVIEWABLE.has(application.status) &&
      profile.userId !== admin.id &&
      loaded.documents.filter((d) => d.supersededAt === null).every((d) => d.scanStatus === 'CLEAN'),
    documents,
    history: history.map(toHistory),
  };
}

const DECISION: Record<KycDecision['kind'], { status: KycStatus; action: KycAuditAction }> = {
  approve: { status: 'APPROVED', action: 'APPROVED' },
  reject: { status: 'REJECTED', action: 'REJECTED' },
  'request-resubmission': { status: 'RESUBMISSION_REQUIRED', action: 'RESUBMISSION_REQUESTED' },
  reopen: { status: 'PENDING', action: 'REOPENED' },
};

/**
 * Where each decision may start: decisions need an application awaiting review; reopening reverses
 * an approval or rejection. RESUBMISSION_REQUIRED is not reopened: the host is already correcting it.
 */
const ALLOWED_FROM: Record<KycDecision['kind'], ReadonlySet<KycStatus>> = {
  approve: REVIEWABLE,
  reject: REVIEWABLE,
  'request-resubmission': REVIEWABLE,
  reopen: new Set(['APPROVED', 'REJECTED']),
};

/**
 * Records an admin decision. The application row is locked, so of two concurrent decisions the
 * second sees the first's outcome; `expectedVersion` makes it fail instead of overwriting, and also
 * rejects a decision made on a page that predates the host's latest submission.
 */
export async function decideKycApplication(
  deps: KycDeps,
  admin: StoredUser,
  applicationId: string,
  decision: KycDecision,
): Promise<AdminKycApplicationSummary> {
  if (!ID.test(applicationId)) throw applicationNotFound();
  const at = now(deps);
  const { status, action } = DECISION[decision.kind];

  return deps.kyc.transaction(async (tx) => {
    // Re-checked under lock: the role may have been revoked since the request began.
    const reviewer = await tx.lockUser(admin.id);
    if (reviewer === null || !isActiveAdmin(reviewer)) throw adminRequired();

    const application = await tx.lockApplication(applicationId);
    if (application === null) throw applicationNotFound();
    const profile = await tx.findHostProfile(application.hostId);
    if (profile === null) throw applicationNotFound();
    if (profile.userId === admin.id) {
      throw new ApiError(403, 'KYC_SELF_REVIEW_FORBIDDEN', 'You cannot review your own identity verification.');
    }
    if (!ALLOWED_FROM[decision.kind].has(application.status)) {
      const message = decision.kind === 'reopen' ? 'Only an approved or rejected application can be reopened.' : 'This application is not awaiting review.';
      throw new ApiError(409, 'KYC_DECISION_CONFLICT', message, {
        status: application.status,
        currentVersion: application.version,
      });
    }
    if (application.version !== decision.input.expectedVersion) {
      throw new ApiError(409, 'KYC_DECISION_CONFLICT', 'This application changed since you loaded it. Reload and review again.', {
        status: application.status,
        currentVersion: application.version,
      });
    }

    const documents = await tx.listDocuments(application.hostId);
    // Approval may only rest on documents that passed the malware scan.
    const notClean = documents.filter((d) => d.scanStatus !== 'CLEAN');
    if (decision.kind === 'approve' && notClean.length > 0) {
      throw new ApiError(409, 'KYC_DECISION_CONFLICT', 'Every document must pass the malware scan before approval.', {
        status: application.status,
        currentVersion: application.version,
        reason: 'DOCUMENTS_NOT_CLEAN',
        documents: notClean.map((d) => ({ id: d.id, documentType: d.documentType, scanStatus: d.scanStatus })),
      });
    }
    let requestedTypes: string[] = [];
    if (decision.kind === 'request-resubmission') {
      requestedTypes = decision.input.documentTypes ?? [...new Set(documents.map((d) => d.documentType))];
    }
    const reopening = decision.kind === 'reopen';
    for (const document of documents) {
      const documentStatus =
        decision.kind === 'request-resubmission'
          ? requestedTypes.includes(document.documentType)
            ? 'RESUBMISSION_REQUIRED'
            : document.status
          : status;
      // Reopening puts the submitted documents back to awaiting review.
      await tx.updateDocument(
        document.id,
        reopening ? { status: documentStatus, reviewedAt: null, reviewedBy: null } : { status: documentStatus, reviewedAt: at, reviewedBy: admin.id },
      );
    }

    const reason = decision.kind === 'approve' ? (decision.input.note ?? null) : decision.input.reason;
    // A reopened application awaits a fresh decision: the previous decision's details live in the audit trail.
    const updated = await tx.updateApplication(application.id, {
      status,
      version: application.version + 1,
      reviewedAt: reopening ? null : at,
      reviewedBy: reopening ? null : admin.id,
      decisionReason: decision.kind === 'approve' || reopening ? null : reason,
      requestedDocumentTypes: requestedTypes,
    });
    await tx.appendAudit({
      applicationId: application.id,
      actorUserId: admin.id,
      actorRole: 'ADMIN',
      action,
      reason,
      metadata: {
        fromStatus: application.status,
        toStatus: status,
        version: updated.version,
        submission: application.submissionCount,
        ...(decision.kind === 'request-resubmission' ? { documentTypes: requestedTypes } : {}),
      },
    });
    logger.info('KYC decision recorded', { applicationId: application.id, decision: status, adminUserId: admin.id });
    return toSummary(updated);
  });
}
