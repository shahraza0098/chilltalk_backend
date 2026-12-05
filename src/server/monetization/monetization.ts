import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { isUniqueViolation } from '@/lib/db-errors';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import type { AdminAuditAction } from '@/server/admin/admin-audit';
import { decisionReasonInput, expectedVersionInput } from '@/server/admin/decision-input';
import { standingGaps, type HostFacts, type StandingGap } from '@/server/discovery/discovery-rules';
import type { DiscoveryStore } from '@/server/discovery/discovery-store';
import { isInGoodStanding, requireApprovedHost, requireHostApplicant, type HostAccessDeps } from '@/server/hosts/host-access';
import type { MonetizationStatus } from '@/server/hosts/host-store';
import { isQualified, toProgress, type QualificationDeps } from '@/server/qualification/qualification';
import type { StoredQualification } from '@/server/qualification/qualification-store';
import type { StoredUser } from '@/server/users/user-store';
import type { MonetizationStore, MonetizationTx, StoredMonetization } from './monetization-store';

/**
 * Host monetization: a qualified host asks for review, an admin activates, rejects or suspends.
 * Separate from the application, KYC and qualification statuses (docs/adr/0005). Activation only
 * changes `HostMonetization` and writes an audit entry: no wallet, coin, earning or payout record is
 * created or changed, and earnings start only from paid calls made afterwards.
 *
 *   (none) / REJECTED --host request--> PENDING_REVIEW --activate--> ACTIVE --suspend--> SUSPENDED
 *                                       PENDING_REVIEW --reject----> REJECTED
 *                                       SUSPENDED      --activate--> ACTIVE
 */

export type MonetizationGap = StandingGap | 'QUALIFICATION_INCOMPLETE';

/** What still stands between a host and activation. Empty means every condition holds. */
export function monetizationGaps(facts: HostFacts, qualification: StoredQualification | null): MonetizationGap[] {
  const gaps: MonetizationGap[] = standingGaps(facts);
  if (!isQualified(qualification)) gaps.push('QUALIFICATION_INCOMPLETE');
  return gaps;
}

export type MonetizationDeps = HostAccessDeps &
  QualificationDeps & {
    discovery: DiscoveryStore;
    monetization: MonetizationStore;
  };

export type MonetizationAdminDeps = QualificationDeps & {
  discovery: DiscoveryStore;
  monetization: MonetizationStore;
};

const ID = /^[a-z0-9]{1,64}$/;
const STATUSES = ['PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'SUSPENDED'] as const;
const ENTRY_LIMIT = 50;

const now = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();
const iso = (date: Date | null) => (date === null ? null : date.toISOString());

function notFound(): ApiError {
  return new ApiError(404, 'MONETIZATION_NOT_FOUND', 'No monetization review exists for this host.');
}

function notEligible(gaps: MonetizationGap[]): ApiError {
  return new ApiError(409, 'MONETIZATION_NOT_ELIGIBLE', 'The host does not meet the monetization requirements.', { gaps });
}

function conflict(message: string, monetization: StoredMonetization | null): ApiError {
  return new ApiError(409, 'MONETIZATION_DECISION_CONFLICT', message, {
    status: monetization?.status ?? null,
    currentVersion: monetization?.version ?? null,
  });
}

// ---------------------------------------------------------------------------
// Host: view and request review
// ---------------------------------------------------------------------------

function toHostMonetization(monetization: StoredMonetization | null) {
  if (monetization === null) return null;
  return {
    status: monetization.status,
    requestedAt: iso(monetization.requestedAt),
    decidedAt: iso(monetization.decidedAt),
    // Shown to the host for rejections and suspensions so they know what to fix; never the admin's identity.
    reason: monetization.status === 'REJECTED' || monetization.status === 'SUSPENDED' ? monetization.decisionReason : null,
    activatedAt: iso(monetization.activatedAt),
  };
}

function canRequest(gaps: MonetizationGap[], monetization: StoredMonetization | null): boolean {
  return gaps.length === 0 && (monetization === null || monetization.status === 'REJECTED');
}

async function hostFacts(deps: { discovery: DiscoveryStore }, hostId: string): Promise<HostFacts> {
  const facts = (await deps.discovery.loadFacts([hostId])).get(hostId);
  if (facts === undefined) throw new Error(`Host ${hostId} has no facts`);
  return facts;
}

/** GET /api/hosts/qualification/me: progress, monetization status and whether review can be requested. */
export async function getMyQualification(deps: MonetizationDeps, clerkUserId: string) {
  const { profile } = await requireHostApplicant(deps, clerkUserId);
  const qualification = (await deps.qualification.findQualifications([profile.id])).get(profile.id) ?? null;
  const monetization = await deps.monetization.find(profile.id);
  const gaps = monetizationGaps(await hostFacts(deps, profile.id), qualification);
  return {
    ...toProgress(qualification),
    monetization: toHostMonetization(monetization),
    canRequestMonetization: canRequest(gaps, monetization),
    monetizationBlockers: gaps,
  };
}

/**
 * The host asks for monetization review. Allowed once every condition holds, from no prior request
 * or after a rejection. Repeating it while pending returns the pending request unchanged.
 */
export async function requestMonetizationReview(deps: MonetizationDeps, clerkUserId: string) {
  const { profile } = await requireApprovedHost(deps, clerkUserId);
  const at = now(deps);
  try {
    return await deps.monetization.transaction(async (tx) => {
      const facts = await tx.lockHostFacts(profile.id);
      if (facts === null) throw notFound();
      const qualification = await tx.lockQualification(profile.id);
      const current = await tx.lockMonetization(profile.id);
      if (current?.status === 'PENDING_REVIEW') return toHostMonetization(current);
      if (current?.status === 'ACTIVE') throw conflict('Monetization is already active.', current);
      if (current?.status === 'SUSPENDED') throw conflict('Monetization is suspended. Contact support to have it reviewed.', current);

      const gaps = monetizationGaps(facts, qualification);
      if (gaps.length > 0) throw notEligible(gaps);
      const values = {
        status: 'PENDING_REVIEW' as const,
        version: (current?.version ?? 0) + 1,
        requestedAt: at,
        decidedAt: null,
        decidedBy: null,
        decisionReason: null,
        activatedAt: current?.activatedAt ?? null,
      };
      const saved = current === null ? await tx.insertMonetization(profile.id, values) : await tx.updateMonetization(current.id, values);
      logger.info('Monetization review requested', { hostProfileId: profile.id });
      return toHostMonetization(saved);
    });
  } catch (error) {
    // Two first requests at once: the other one created the row.
    if (isUniqueViolation(error)) return toHostMonetization(await deps.monetization.find(profile.id));
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Admin: queue, detail, decisions
// ---------------------------------------------------------------------------

export const monetizationListQuerySchema = z.strictObject({
  status: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '') return ['PENDING_REVIEW'] as MonetizationStatus[];
      if (value === 'ALL') return [...STATUSES] as MonetizationStatus[];
      const statuses = [...new Set(value.split(','))];
      if (statuses.some((s) => !(STATUSES as readonly string[]).includes(s))) {
        ctx.addIssue({ code: 'custom', message: `Unknown status. Use ALL or any of ${STATUSES.join(', ')}.` });
        return z.NEVER;
      }
      return statuses as MonetizationStatus[];
    }),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const activateMonetizationSchema = z.strictObject({ expectedVersion: expectedVersionInput, note: decisionReasonInput.optional() });
export const rejectMonetizationSchema = z.strictObject({ expectedVersion: expectedVersionInput, reason: decisionReasonInput });
export const suspendMonetizationSchema = z.strictObject({ expectedVersion: expectedVersionInput, reason: decisionReasonInput });

export type MonetizationDecision =
  | { kind: 'activate'; input: z.output<typeof activateMonetizationSchema> }
  | { kind: 'reject'; input: z.output<typeof rejectMonetizationSchema> }
  | { kind: 'suspend'; input: z.output<typeof suspendMonetizationSchema> };

function toAdminMonetization(monetization: StoredMonetization) {
  return {
    hostId: monetization.hostId,
    status: monetization.status,
    version: monetization.version,
    requestedAt: iso(monetization.requestedAt),
    decidedAt: iso(monetization.decidedAt),
    decidedBy: monetization.decidedBy,
    decisionReason: monetization.decisionReason,
    activatedAt: iso(monetization.activatedAt),
  };
}

function hostSummary(facts: HostFacts) {
  return {
    hostId: facts.hostId,
    userId: facts.userId,
    displayName: facts.displayName,
    applicationStatus: facts.verificationStatus,
    isApproved: facts.isApproved,
    kycStatus: facts.kycStatus ?? 'NOT_SUBMITTED',
    accountStatus: facts.ownerStatus,
    accountInGoodStanding: isInGoodStanding({ status: facts.ownerStatus, deletedAt: facts.ownerDeletedAt }),
    removedFromDiscovery: facts.discoveryHiddenAt !== null,
  };
}

export async function listMonetizationReviews(deps: MonetizationAdminDeps, _admin: StoredUser, query: z.output<typeof monetizationListQuerySchema>) {
  const { rows, total } = await deps.monetization.list({
    statuses: query.status,
    limit: query.pageSize,
    offset: (query.page - 1) * query.pageSize,
  });
  const ids = rows.map((r) => r.hostId);
  const facts = await deps.discovery.loadFacts(ids);
  const qualifications = await deps.qualification.findQualifications(ids);
  const items = rows.map((row) => {
    const f = facts.get(row.hostId);
    const q = qualifications.get(row.hostId) ?? null;
    return {
      ...toAdminMonetization(row),
      host: f === undefined ? null : hostSummary(f),
      qualification: toProgress(q),
      eligible: f !== undefined && monetizationGaps(f, q).length === 0,
    };
  });
  return { items, page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
}

/** Everything an admin needs to decide: host, KYC and application summary, qualification with recent calls and fraud signals, checks, history. */
export async function getMonetizationReview(deps: MonetizationAdminDeps, admin: StoredUser, hostId: string) {
  if (!ID.test(hostId)) throw notFound();
  const facts = (await deps.discovery.loadFacts([hostId])).get(hostId);
  if (facts === undefined) throw notFound();
  const qualification = (await deps.qualification.findQualifications([hostId])).get(hostId) ?? null;
  const monetization = await deps.monetization.find(hostId);
  const entries = await deps.qualification.listEntries(hostId, ENTRY_LIMIT);
  const summary = await deps.qualification.summarize(hostId);
  const history = await deps.monetization.listHistory(hostId);
  const gaps = monetizationGaps(facts, qualification);
  const selfReview = facts.userId === admin.id;
  const status = monetization?.status ?? null;
  return {
    host: hostSummary(facts),
    monetization: monetization === null ? null : toAdminMonetization(monetization),
    qualification: {
      ...toProgress(qualification),
      summary,
      recentCalls: entries.map((e) => ({
        callId: e.callId,
        customerId: e.customerId,
        eligibleSeconds: e.eligibleSeconds,
        flags: [...e.flags],
        verifiedAt: e.verifiedAt.toISOString(),
      })),
    },
    checks: { gaps, selfReview },
    canActivate: !selfReview && gaps.length === 0 && (status === 'PENDING_REVIEW' || status === 'SUSPENDED'),
    canReject: !selfReview && status === 'PENDING_REVIEW',
    canSuspend: !selfReview && status === 'ACTIVE',
    history: history.map((h) => ({ ...h, createdAt: h.createdAt.toISOString() })),
  };
}

const DECISION: Record<MonetizationDecision['kind'], { status: MonetizationStatus; action: AdminAuditAction; from: ReadonlySet<MonetizationStatus> }> = {
  activate: { status: 'ACTIVE', action: 'MONETIZATION_ACTIVATED', from: new Set(['PENDING_REVIEW', 'SUSPENDED']) },
  reject: { status: 'REJECTED', action: 'MONETIZATION_REJECTED', from: new Set(['PENDING_REVIEW']) },
  suspend: { status: 'SUSPENDED', action: 'MONETIZATION_SUSPENDED', from: new Set(['ACTIVE']) },
};

async function lockForDecision(tx: MonetizationTx, admin: StoredUser, hostId: string) {
  // Re-checked under lock: the role may have been revoked since the request began.
  const actor = await tx.lockUser(admin.id);
  if (actor === null || !isActiveAdmin(actor)) throw adminRequired();
  const facts = await tx.lockHostFacts(hostId);
  if (facts === null) throw notFound();
  if (facts.userId === admin.id) {
    throw new ApiError(403, 'MONETIZATION_SELF_REVIEW_FORBIDDEN', 'You cannot decide monetization for your own host profile.');
  }
  const qualification = await tx.lockQualification(hostId);
  const monetization = await tx.lockMonetization(hostId);
  return { facts, qualification, monetization };
}

/**
 * Records an admin monetization decision. Every condition is re-checked inside the transaction
 * with the rows it reads locked; `expectedVersion` refuses a decision on a state the admin did not
 * see and a duplicate activation. Writes only `HostMonetization` and its audit entry.
 */
export async function decideMonetization(deps: MonetizationAdminDeps, admin: StoredUser, hostId: string, decision: MonetizationDecision) {
  if (!ID.test(hostId)) throw notFound();
  const at = now(deps);
  const { status, action, from } = DECISION[decision.kind];

  return deps.monetization.transaction(async (tx) => {
    const { facts, qualification, monetization } = await lockForDecision(tx, admin, hostId);
    if (monetization === null) throw notFound();
    if (!from.has(monetization.status)) {
      throw conflict(
        decision.kind === 'activate' && monetization.status === 'ACTIVE'
          ? 'Monetization is already active.'
          : `Monetization cannot be ${decision.kind === 'activate' ? 'activated' : decision.kind === 'reject' ? 'rejected' : 'suspended'} from ${monetization.status}.`,
        monetization,
      );
    }
    if (monetization.version !== decision.input.expectedVersion) {
      throw conflict('This monetization review changed since you loaded it. Reload and review again.', monetization);
    }
    if (decision.kind === 'activate') {
      const gaps = monetizationGaps(facts, qualification);
      if (gaps.length > 0) throw notEligible(gaps);
    }

    const reason = decision.kind === 'activate' ? (decision.input.note ?? null) : decision.input.reason;
    const updated = await tx.updateMonetization(monetization.id, {
      status,
      version: monetization.version + 1,
      requestedAt: monetization.requestedAt,
      decidedAt: at,
      decidedBy: admin.id,
      decisionReason: reason,
      activatedAt: decision.kind === 'activate' ? at : monetization.activatedAt,
    });
    await tx.appendAudit({
      actorId: admin.id,
      action,
      entityType: 'HostMonetization',
      entityId: hostId,
      oldValues: { status: monetization.status, version: monetization.version },
      newValues: {
        status,
        version: updated.version,
        reason,
        hostUserId: facts.userId,
        completedSeconds: qualification?.completedSeconds ?? 0,
        kycStatus: facts.kycStatus,
      },
    });
    logger.info('Monetization decision recorded', { hostProfileId: hostId, decision: status, adminUserId: admin.id });
    return toAdminMonetization(updated);
  });
}
