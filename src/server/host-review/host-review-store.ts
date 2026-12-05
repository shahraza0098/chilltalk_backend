import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { AdminAuditEntry, AdminAuditValues } from '@/server/admin/admin-audit';
import {
  PROFILE_COLUMNS,
  prismaHostTx,
  REVISION_COLUMNS,
  type HostCategoryRef,
  type HostVerificationStatus,
  type StoredHostProfile,
  type StoredHostRevision,
} from '@/server/hosts/host-store';
import type { DocumentScanStatus, KycStatus, StoredKycApplication } from '@/server/kyc/kyc-store';
import type { StoredUser } from '@/server/users/user-store';

/**
 * Persistence for admin review of host applications. Reads span the host profile, its user, its
 * KYC application and the admin audit history; the only write is a review decision, made together
 * with its AdminAuditLog entry in one transaction. Host applicants never reach this store.
 */

export type ReviewApplicant = Pick<
  StoredUser,
  'id' | 'clerkUserId' | 'name' | 'email' | 'role' | 'status' | 'dateOfBirth' | 'ageVerifiedAt' | 'deletedAt' | 'createdAt'
>;

export type ReviewKyc = Pick<
  StoredKycApplication,
  'id' | 'status' | 'version' | 'submissionCount' | 'submittedAt' | 'reviewedAt' | 'decisionReason' | 'requestedDocumentTypes'
>;

export type ReviewKycDocument = { id: string; documentType: string; status: KycStatus; scanStatus: DocumentScanStatus };

/** The only HostProfile columns an admin decision writes. */
export type HostReviewDecision = {
  /** UNDER_REVIEW when an admin reopens a decided application. */
  verificationStatus: Extract<HostVerificationStatus, 'APPROVED' | 'REJECTED' | 'RESUBMISSION_REQUIRED' | 'UNDER_REVIEW'>;
  isApproved: boolean;
  applicationReviewedAt: Date;
  applicationReviewedBy: string;
  applicationDecisionReason: string | null;
  applicationVersion: number;
};

export type AdminAuditRecord = AdminAuditEntry & { id: string; createdAt: Date };

export type HostListFilter = {
  statuses: HostVerificationStatus[];
  /** When set, only these host profiles (from a search). */
  hostIds?: string[];
  sort: 'submittedAt' | '-submittedAt';
  limit: number;
  offset: number;
};

export type RevisionStatus = Extract<HostVerificationStatus, 'PENDING' | 'APPROVED' | 'REJECTED'>;

export type RevisionListFilter = {
  statuses: RevisionStatus[];
  sort: 'submittedAt' | '-submittedAt';
  limit: number;
  offset: number;
};

/** Published content an approved revision writes to HostProfile (categories are replaced separately). */
export type PublishedContent = Pick<StoredHostProfile, 'bio' | 'profileImage' | 'gender' | 'languages'>;

export interface HostReviewTx {
  /** Returns the user, row-locked until the transaction ends, or null. */
  lockUser(userId: string): Promise<ReviewApplicant | null>;
  findUser(userId: string): Promise<ReviewApplicant | null>;
  /** Returns the host profile, row-locked when `lock` is set, or null. */
  findHost(hostId: string, options?: { lock?: boolean }): Promise<StoredHostProfile | null>;
  listHosts(filter: HostListFilter): Promise<{ rows: StoredHostProfile[]; total: number }>;
  /** Host ids matching a host/user/Clerk id exactly, or whose applicant's name contains `term`. */
  searchHostIds(term: string, limit: number): Promise<string[]>;
  listCategories(hostId: string): Promise<HostCategoryRef[]>;
  findKyc(hostId: string): Promise<ReviewKyc | null>;
  /** The host's current (not superseded) KYC documents: metadata only. */
  listKycDocuments(hostId: string): Promise<ReviewKycDocument[]>;
  recordDecision(hostId: string, decision: HostReviewDecision): Promise<StoredHostProfile>;
  appendAudit(entry: AdminAuditEntry): Promise<void>;
  /** AdminAuditLog entries about this host profile, oldest first. */
  listReviewHistory(hostId: string): Promise<AdminAuditRecord[]>;

  /** A profile revision (including superseded ones), row-locked when `lock` is set, or null. */
  findRevision(id: string, options?: { lock?: boolean }): Promise<StoredHostRevision | null>;
  /** Revisions that were not superseded, by status. */
  listRevisions(filter: RevisionListFilter): Promise<{ rows: StoredHostRevision[]; total: number }>;
  decideRevision(
    id: string,
    decision: { status: 'APPROVED' | 'REJECTED'; reviewedAt: Date; reviewedBy: string; decisionReason: string | null },
  ): Promise<StoredHostRevision>;
  /** Writes approved content to the published profile. */
  publishContent(hostId: string, content: PublishedContent, applicationVersion: number): Promise<StoredHostProfile>;
  replaceCategories(hostId: string, categoryIds: string[]): Promise<void>;
  findActiveCategories(ids: string[]): Promise<HostCategoryRef[]>;
  /** Retires pending and rejected revisions (e.g. when the application is reopened). */
  supersedeOpenRevisions(hostId: string, at: Date): Promise<void>;
}

export interface HostReviewStore {
  transaction<T>(fn: (tx: HostReviewTx) => Promise<T>): Promise<T>;
}

const APPLICANT_COLUMNS = [
  'id',
  'clerkUserId',
  'name',
  'email',
  'role',
  'status',
  'dateOfBirth',
  'ageVerifiedAt',
  'deletedAt',
  'createdAt',
] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Exported for database smoke checks; application code goes through `prismaHostReviewStore`. */
export function prismaHostReviewTx(tx: PrismaTx): HostReviewTx {
  const { User, HostProfile, HostKycApplication, HostVerificationDocument, AdminAuditLog, HostProfileRevision } = tx.orm.public;
  const hosts = prismaHostTx(tx);

  function matching(filter: Pick<HostListFilter, 'statuses' | 'hostIds'>) {
    return HostProfile.where((h) =>
      filter.hostIds === undefined
        ? h.verificationStatus.in(filter.statuses)
        : and(h.verificationStatus.in(filter.statuses), h.id.in(filter.hostIds)),
    );
  }

  return {
    lockUser(userId) {
      return User.select(...APPLICANT_COLUMNS).where({ id: userId }).forNoKeyUpdate().first();
    },
    findUser(userId) {
      return User.select(...APPLICANT_COLUMNS).where({ id: userId }).first();
    },
    findHost(hostId, { lock = false } = {}) {
      const query = HostProfile.select(...PROFILE_COLUMNS).where({ id: hostId });
      return lock ? query.forNoKeyUpdate().first() : query.first();
    },
    async listHosts(filter) {
      if (filter.hostIds !== undefined && filter.hostIds.length === 0) return { rows: [], total: 0 };
      const { total } = await matching(filter).aggregate((a) => ({ total: a.count() }));
      const rows = await matching(filter)
        .select(...PROFILE_COLUMNS)
        .orderBy([
          (h) =>
            filter.sort === 'submittedAt'
              ? h.applicationSubmittedAt.asc({ nulls: 'last' })
              : h.applicationSubmittedAt.desc({ nulls: 'last' }),
          (h) => h.id.asc(),
        ])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async searchHostIds(term, limit) {
      const users = await User.select('id')
        .where((u) => or(u.clerkUserId.eq(term), u.id.eq(term), u.name.ilike(likePattern(term))))
        .limit(limit)
        .all();
      const userIds = users.map((u) => u.id);
      const found = await HostProfile.select('id')
        .where((h) => (userIds.length > 0 ? or(h.id.eq(term), h.userId.in(userIds)) : h.id.eq(term)))
        .limit(limit)
        .all();
      return found.map((h) => h.id);
    },
    listCategories(hostId) {
      return hosts.listCategories(hostId);
    },
    findKyc(hostId) {
      return HostKycApplication.select(
        'id',
        'status',
        'version',
        'submissionCount',
        'submittedAt',
        'reviewedAt',
        'decisionReason',
        'requestedDocumentTypes',
      )
        .where({ hostId })
        .first();
    },
    async listKycDocuments(hostId) {
      return HostVerificationDocument.select('id', 'documentType', 'status', 'scanStatus')
        .where((d) => and(d.hostId.eq(hostId), d.supersededAt.isNull()))
        .orderBy([(d) => d.createdAt.asc(), (d) => d.id.asc()])
        .all();
    },
    async recordDecision(hostId, decision) {
      const row = await HostProfile.where({ id: hostId }).select(...PROFILE_COLUMNS).update(decision);
      if (row === null) throw new Error('Host profile disappeared inside its own transaction');
      return row;
    },
    async appendAudit(entry) {
      await AdminAuditLog.create({
        adminId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        oldValues: entry.oldValues ?? null,
        newValues: entry.newValues ?? null,
      });
    },
    async listReviewHistory(hostId) {
      const rows = await AdminAuditLog.select('id', 'adminId', 'action', 'entityType', 'entityId', 'oldValues', 'newValues', 'createdAt')
        .where({ entityType: 'HostProfile', entityId: hostId })
        .orderBy([(e) => e.createdAt.asc(), (e) => e.id.asc()])
        .all();
      return rows.map((row) => ({
        id: row.id,
        actorId: row.adminId,
        action: row.action as AdminAuditEntry['action'],
        entityType: 'HostProfile' as const,
        entityId: row.entityId,
        oldValues: (row.oldValues ?? null) as AdminAuditValues | null,
        newValues: (row.newValues ?? null) as AdminAuditValues | null,
        createdAt: row.createdAt,
      }));
    },
    findRevision(id, { lock = false } = {}) {
      const query = HostProfileRevision.select(...REVISION_COLUMNS).where({ id });
      return lock ? query.forNoKeyUpdate().first() : query.first();
    },
    async listRevisions(filter) {
      const open = () => HostProfileRevision.where((r) => and(r.status.in(filter.statuses), r.supersededAt.isNull()));
      const { total } = await open().aggregate((a) => ({ total: a.count() }));
      const rows = await open()
        .select(...REVISION_COLUMNS)
        .orderBy([(r) => (filter.sort === 'submittedAt' ? r.submittedAt.asc() : r.submittedAt.desc()), (r) => r.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async decideRevision(id, decision) {
      const row = await HostProfileRevision.where({ id }).select(...REVISION_COLUMNS).update(decision);
      if (row === null) throw new Error('Revision disappeared inside its own transaction');
      return row;
    },
    async publishContent(hostId, content, applicationVersion) {
      const row = await HostProfile.where({ id: hostId })
        .select(...PROFILE_COLUMNS)
        .update({ ...content, languages: [...content.languages], applicationVersion });
      if (row === null) throw new Error('Host profile disappeared inside its own transaction');
      return row;
    },
    replaceCategories(hostId, categoryIds) {
      return hosts.replaceCategories(hostId, categoryIds);
    },
    findActiveCategories(ids) {
      return hosts.findActiveCategories(ids);
    },
    supersedeOpenRevisions(hostId, at) {
      return hosts.supersedeOpenRevisions(hostId, at);
    },
  };
}

export const prismaHostReviewStore: HostReviewStore = {
  transaction(fn) {
    return db.transaction((tx) => fn(prismaHostReviewTx(tx)));
  },
};
