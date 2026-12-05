import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import { decisionReasonInput } from '@/server/admin/decision-input';
import { isPublished, signProfileImage } from '@/server/hosts/host-profile';
import type { StoredHostRevision } from '@/server/hosts/host-store';
import type { StoredUser } from '@/server/users/user-store';
import type { HostReviewDeps } from './host-review';
import type { RevisionStatus } from './host-review-store';

/**
 * Moderation of changes approved hosts propose to their public profile (HostProfileRevision).
 * The published profile (HostProfile) changes only when an admin approves a revision; the host
 * application's own approval is untouched. Callers pass an administrator authorized by `requireAdmin`.
 */

const ID = /^[a-z0-9]{1,64}$/;
const now = (deps: Pick<HostReviewDeps, 'now'>) => deps.now?.() ?? new Date();
const iso = (date: Date | null) => (date === null ? null : date.toISOString());

function changeNotFound(): ApiError {
  return new ApiError(404, 'HOST_PROFILE_CHANGE_NOT_FOUND', 'Profile change not found.');
}

function conflict(message: string, details: Record<string, unknown>): ApiError {
  return new ApiError(409, 'HOST_PROFILE_CHANGE_CONFLICT', message, details);
}

export const profileChangeListQuerySchema = z.strictObject({
  status: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const all: RevisionStatus[] = ['PENDING', 'APPROVED', 'REJECTED'];
      if (value === undefined || value === '') return ['PENDING'] as RevisionStatus[];
      if (value === 'ALL') return all;
      const statuses = [...new Set(value.split(','))];
      if (statuses.some((s) => !(all as string[]).includes(s))) {
        ctx.addIssue({ code: 'custom', message: 'Unknown status. Use ALL or any of PENDING, APPROVED, REJECTED.' });
        return z.NEVER;
      }
      return statuses as RevisionStatus[];
    }),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['submittedAt', '-submittedAt']).default('submittedAt'),
});

export const approveProfileChangeSchema = z.strictObject({ note: decisionReasonInput.optional() });
export const rejectProfileChangeSchema = z.strictObject({ reason: decisionReasonInput });

export type ProfileChangeListQuery = z.output<typeof profileChangeListQuerySchema>;
export type ProfileChangeDecision =
  | { kind: 'approve'; input: z.output<typeof approveProfileChangeSchema> }
  | { kind: 'reject'; input: z.output<typeof rejectProfileChangeSchema> };

function toRevisionSummary(revision: StoredHostRevision) {
  return {
    id: revision.id,
    hostId: revision.hostId,
    status: revision.status,
    changedFields: [...revision.changedFields],
    submittedAt: revision.submittedAt.toISOString(),
    reviewedAt: iso(revision.reviewedAt),
    reviewedBy: revision.reviewedBy,
    decisionReason: revision.decisionReason,
    superseded: revision.supersededAt !== null,
  };
}

/** The moderation queue: pending changes by default, oldest first. */
export async function listProfileChanges(deps: HostReviewDeps, _admin: StoredUser, query: ProfileChangeListQuery) {
  return deps.reviews.transaction(async (tx) => {
    const { rows, total } = await tx.listRevisions({
      statuses: query.status,
      sort: query.sort,
      limit: query.pageSize,
      offset: (query.page - 1) * query.pageSize,
    });
    const items = [];
    for (const revision of rows) {
      const host = await tx.findHost(revision.hostId);
      const owner = host === null ? null : await tx.findUser(host.userId);
      items.push({ ...toRevisionSummary(revision), displayName: owner?.name ?? null });
    }
    return { items, page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
  });
}

/** One proposed change next to the published content it would replace. */
export async function getProfileChange(deps: HostReviewDeps, admin: StoredUser, revisionId: string) {
  if (!ID.test(revisionId)) throw changeNotFound();
  return deps.reviews.transaction(async (tx) => {
    const revision = await tx.findRevision(revisionId);
    if (revision === null) throw changeNotFound();
    const host = await tx.findHost(revision.hostId);
    if (host === null) throw changeNotFound();
    const owner = await tx.findUser(host.userId);
    const publishedCategories = await tx.listCategories(host.id);
    const proposedCategories = [...(await tx.findActiveCategories([...revision.categoryIds]))].sort((a, b) => a.name.localeCompare(b.name));
    return {
      revision: toRevisionSummary(revision),
      host: {
        hostId: host.id,
        userId: host.userId,
        displayName: owner?.name ?? null,
        applicationStatus: host.verificationStatus,
        published: isPublished(host),
        accountStatus: owner?.status ?? null,
      },
      published: {
        bio: host.bio,
        profileImageUrl: await signProfileImage(deps.imageStorage, host.profileImage),
        gender: host.gender,
        languages: [...host.languages],
        categories: publishedCategories,
      },
      proposed: {
        bio: revision.bio,
        profileImageUrl: await signProfileImage(deps.imageStorage, revision.profileImage),
        gender: revision.gender,
        languages: [...revision.languages],
        categories: proposedCategories,
        /** Requested categories that are no longer available. */
        unavailableCategoryIds: revision.categoryIds.filter((id) => !proposedCategories.some((c) => c.id === id)),
      },
      canDecide: revision.status === 'PENDING' && revision.supersededAt === null && host.userId !== admin.id,
    };
  });
}

/**
 * Approves (publishes) or rejects a pending profile change. The revision and the host profile are
 * locked; a revision that was decided, replaced or withdrawn meanwhile is refused. Publishing
 * requires the host to still be approved and every proposed category to still be available.
 */
export async function decideProfileChange(deps: HostReviewDeps, admin: StoredUser, revisionId: string, decision: ProfileChangeDecision) {
  if (!ID.test(revisionId)) throw changeNotFound();
  const at = now(deps);
  return deps.reviews.transaction(async (tx) => {
    const reviewer = await tx.lockUser(admin.id);
    if (reviewer === null || !isActiveAdmin(reviewer)) throw adminRequired();

    const revision = await tx.findRevision(revisionId, { lock: true });
    if (revision === null) throw changeNotFound();
    const host = await tx.findHost(revision.hostId, { lock: true });
    if (host === null) throw changeNotFound();
    if (host.userId === admin.id) {
      throw new ApiError(403, 'HOST_SELF_REVIEW_FORBIDDEN', 'You cannot moderate your own profile.');
    }
    if (revision.status !== 'PENDING' || revision.supersededAt !== null) {
      throw conflict('This change is no longer awaiting moderation.', { status: revision.status, superseded: revision.supersededAt !== null });
    }

    let version = host.applicationVersion;
    if (decision.kind === 'approve') {
      if (!isPublished(host)) throw conflict('The host is no longer approved.', { reason: 'HOST_NOT_APPROVED', applicationStatus: host.verificationStatus });
      const available = await tx.findActiveCategories([...revision.categoryIds]);
      if (available.length !== revision.categoryIds.length) {
        throw conflict('Some proposed categories are no longer available.', {
          reason: 'CATEGORY_UNAVAILABLE',
          unavailableCategoryIds: revision.categoryIds.filter((id) => !available.some((c) => c.id === id)),
        });
      }
      version = host.applicationVersion + 1;
      await tx.publishContent(host.id, { bio: revision.bio, profileImage: revision.profileImage, gender: revision.gender, languages: revision.languages }, version);
      await tx.replaceCategories(host.id, [...revision.categoryIds]);
    }

    const reason = decision.kind === 'approve' ? (decision.input.note ?? null) : decision.input.reason;
    const updated = await tx.decideRevision(revision.id, {
      status: decision.kind === 'approve' ? 'APPROVED' : 'REJECTED',
      reviewedAt: at,
      reviewedBy: admin.id,
      decisionReason: decision.kind === 'approve' ? null : reason,
    });
    await tx.appendAudit({
      actorId: admin.id,
      action: decision.kind === 'approve' ? 'HOST_PROFILE_CHANGES_APPROVED' : 'HOST_PROFILE_CHANGES_REJECTED',
      entityType: 'HostProfile',
      entityId: host.id,
      oldValues: { revisionStatus: 'PENDING', version: host.applicationVersion },
      newValues: { revisionId: revision.id, revisionStatus: updated.status, changedFields: revision.changedFields.join(','), version, reason },
    });
    logger.info('Host profile change moderated', { hostProfileId: host.id, revisionId: revision.id, decision: updated.status, adminUserId: admin.id });
    return toRevisionSummary(updated);
  });
}
