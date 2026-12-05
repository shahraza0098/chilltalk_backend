import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { HostVerificationStatus } from '@/server/hosts/host-store';
import type { StoredUser } from '@/server/users/user-store';

/**
 * Persistence port for the KYC module. Host and admin logic is written against these primitives
 * so it can be tested with an in-memory store; the Prisma implementation keeps each primitive to
 * one or two queries and runs every call inside the caller's transaction.
 */

export type KycStatus = HostVerificationStatus;
export type KycActorRole = 'HOST' | 'ADMIN' | 'SYSTEM';
export type DocumentScanStatus = 'PENDING_SCAN' | 'SCANNING' | 'CLEAN' | 'INFECTED' | 'SCAN_FAILED';
export type KycAuditAction =
  | 'UPLOAD_URL_ISSUED'
  | 'DOCUMENT_ADDED'
  | 'DOCUMENT_REPLACED'
  | 'DOCUMENT_DELETED'
  | 'SUBMITTED'
  | 'RESUBMITTED'
  | 'DOCUMENTS_ACCESSED'
  | 'APPROVED'
  | 'REJECTED'
  | 'RESUBMISSION_REQUESTED'
  | 'REOPENED'
  | 'DOCUMENT_SCAN_CLEAN'
  | 'DOCUMENT_INFECTED'
  | 'DOCUMENT_SCAN_FAILED';

export type KycUser = Pick<StoredUser, 'id' | 'name' | 'role' | 'status' | 'dateOfBirth' | 'deletedAt'>;
export type KycHostProfile = { id: string; userId: string; verificationStatus: HostVerificationStatus; isApproved: boolean };

export type StoredKycApplication = {
  id: string;
  hostId: string;
  status: KycStatus;
  version: number;
  submissionCount: number;
  submittedAt: Date | null;
  reviewedAt: Date | null;
  reviewedBy: string | null;
  decisionReason: string | null;
  requestedDocumentTypes: readonly string[];
  createdAt: Date;
  updatedAt: Date;
};

/** Columns KYC logic writes on an application. */
export type KycApplicationWrite = Partial<
  Pick<
    StoredKycApplication,
    'status' | 'version' | 'submissionCount' | 'submittedAt' | 'reviewedAt' | 'reviewedBy' | 'decisionReason'
  > & { requestedDocumentTypes: string[] }
>;

export type StoredKycDocument = {
  id: string;
  hostId: string;
  documentType: string;
  storageKey: string;
  documentHash: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  status: KycStatus;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  remarks: string | null;
  submittedAt: Date | null;
  supersededAt: Date | null;
  scanStatus: DocumentScanStatus;
  scanAttempts: number;
  scanStartedAt: Date | null;
  scannedAt: Date | null;
  scanEngine: string | null;
  scanDetail: string | null;
  createdAt: Date;
};

export type KycDocumentInsert = Pick<
  StoredKycDocument,
  'hostId' | 'documentType' | 'storageKey' | 'documentHash' | 'mimeType' | 'sizeBytes' | 'status' | 'scanStatus'
>;
export type KycDocumentWrite = Partial<
  Pick<
    StoredKycDocument,
    | 'status'
    | 'reviewedBy'
    | 'reviewedAt'
    | 'remarks'
    | 'submittedAt'
    | 'supersededAt'
    | 'scanStatus'
    | 'scanAttempts'
    | 'scanStartedAt'
    | 'scannedAt'
    | 'scanEngine'
    | 'scanDetail'
  >
>;

/** Non-sensitive context only: document types, statuses, counts. Never contents or identity numbers. */
export type KycAuditMetadata = Record<string, string | number | boolean | null | string[]>;

export type KycAuditEntry = {
  applicationId: string;
  documentId?: string | null;
  actorUserId: string;
  actorRole: KycActorRole;
  action: KycAuditAction;
  reason?: string | null;
  metadata?: KycAuditMetadata | null;
};

export type StoredKycAuditEvent = Required<KycAuditEntry> & { id: string; createdAt: Date };

export type KycListFilter = {
  statuses: KycStatus[];
  /** When set, only these hosts' applications (from a name search). */
  hostIds?: string[];
  /** Exact application or host id match (search by id). */
  id?: string;
  sort: 'submittedAt' | '-submittedAt';
  limit: number;
  offset: number;
};

export interface KycTx {
  /** Returns the user, row-locked until the transaction ends, or null. */
  lockUser(userId: string): Promise<KycUser | null>;
  findUser(userId: string): Promise<KycUser | null>;
  findHostProfileByUserId(userId: string): Promise<KycHostProfile | null>;
  findHostProfile(hostId: string): Promise<KycHostProfile | null>;

  /** Returns the host's KYC application, creating it if absent, row-locked until the transaction ends. */
  ensureApplication(hostId: string): Promise<StoredKycApplication>;
  findApplicationByHost(hostId: string): Promise<StoredKycApplication | null>;
  findApplication(id: string): Promise<StoredKycApplication | null>;
  /** Returns the application row-locked until the transaction ends, or null. */
  lockApplication(id: string): Promise<StoredKycApplication | null>;
  updateApplication(id: string, values: KycApplicationWrite): Promise<StoredKycApplication>;
  listApplications(filter: KycListFilter): Promise<{ rows: StoredKycApplication[]; total: number }>;
  /** Host ids whose owner's name contains `query` (case-insensitive). */
  findHostIdsByOwnerName(query: string, limit: number): Promise<string[]>;

  /** The host's documents, oldest first. Superseded documents are included only when asked. */
  listDocuments(hostId: string, options?: { includeSuperseded?: boolean }): Promise<StoredKycDocument[]>;
  findDocument(id: string): Promise<StoredKycDocument | null>;
  /** Returns the document row-locked until the transaction ends, or null. */
  lockDocument(id: string): Promise<StoredKycDocument | null>;
  /** Current (not superseded) documents whose scan is pending, running or failed, oldest scan first. */
  listDocumentsNeedingScan(limit: number): Promise<StoredKycDocument[]>;
  /** Document counts per scan status, for monitoring. */
  countDocumentsByScanStatus(): Promise<Partial<Record<DocumentScanStatus, number>>>;
  findDocumentByStorageKey(storageKey: string): Promise<StoredKycDocument | null>;
  insertDocument(values: KycDocumentInsert): Promise<StoredKycDocument>;
  updateDocument(id: string, values: KycDocumentWrite): Promise<StoredKycDocument>;
  deleteDocument(id: string): Promise<void>;

  appendAudit(entry: KycAuditEntry): Promise<void>;
  countAudit(actorUserId: string, action: KycAuditAction, since: Date): Promise<number>;
  listAudit(applicationId: string): Promise<StoredKycAuditEvent[]>;
}

export interface KycStore {
  transaction<T>(fn: (tx: KycTx) => Promise<T>): Promise<T>;
}

const USER_COLUMNS = ['id', 'name', 'role', 'status', 'dateOfBirth', 'deletedAt'] as const;
const PROFILE_COLUMNS = ['id', 'userId', 'verificationStatus', 'isApproved'] as const;
const APPLICATION_COLUMNS = [
  'id',
  'hostId',
  'status',
  'version',
  'submissionCount',
  'submittedAt',
  'reviewedAt',
  'reviewedBy',
  'decisionReason',
  'requestedDocumentTypes',
  'createdAt',
  'updatedAt',
] as const;
const DOCUMENT_COLUMNS = [
  'id',
  'hostId',
  'documentType',
  'storageKey',
  'documentHash',
  'mimeType',
  'sizeBytes',
  'status',
  'reviewedBy',
  'reviewedAt',
  'remarks',
  'submittedAt',
  'supersededAt',
  'scanStatus',
  'scanAttempts',
  'scanStartedAt',
  'scannedAt',
  'scanEngine',
  'scanDetail',
  'createdAt',
] as const;
const AUDIT_COLUMNS = [
  'id',
  'applicationId',
  'documentId',
  'actorUserId',
  'actorRole',
  'action',
  'reason',
  'metadata',
  'createdAt',
] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Escapes LIKE wildcards so a search term matches literally. */
function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Exported for database smoke checks; application code goes through `prismaKycStore`. */
export function prismaKycTx(tx: PrismaTx): KycTx {
  const { User, HostProfile, HostKycApplication, HostVerificationDocument, HostKycAuditEvent } = tx.orm.public;

  function applicationsMatching(filter: Pick<KycListFilter, 'statuses' | 'hostIds' | 'id'>) {
    return HostKycApplication.where((a) => {
      const clauses = [a.status.in(filter.statuses)];
      if (filter.hostIds !== undefined) clauses.push(a.hostId.in(filter.hostIds));
      if (filter.id !== undefined) clauses.push(or(a.id.eq(filter.id), a.hostId.eq(filter.id)));
      return and(...clauses);
    });
  }

  return {
    lockUser(userId) {
      return User.select(...USER_COLUMNS).where({ id: userId }).forNoKeyUpdate().first();
    },
    findUser(userId) {
      return User.select(...USER_COLUMNS).where({ id: userId }).first();
    },
    findHostProfileByUserId(userId) {
      return HostProfile.select(...PROFILE_COLUMNS).where({ userId }).first();
    },
    findHostProfile(hostId) {
      return HostProfile.select(...PROFILE_COLUMNS).where({ id: hostId }).first();
    },

    ensureApplication(hostId) {
      // An empty `update` still takes the conflict branch (DO UPDATE), which locks the row.
      return HostKycApplication.select(...APPLICATION_COLUMNS).upsert({ create: { hostId }, update: {}, conflictOn: { hostId } });
    },
    findApplicationByHost(hostId) {
      return HostKycApplication.select(...APPLICATION_COLUMNS).where({ hostId }).first();
    },
    findApplication(id) {
      return HostKycApplication.select(...APPLICATION_COLUMNS).where({ id }).first();
    },
    lockApplication(id) {
      // FOR NO KEY UPDATE: blocks a concurrent decision on this row, not audit inserts referencing it.
      return HostKycApplication.select(...APPLICATION_COLUMNS).where({ id }).forNoKeyUpdate().first();
    },
    async updateApplication(id, values) {
      const row = await HostKycApplication.where({ id }).select(...APPLICATION_COLUMNS).update(values);
      if (row === null) throw new Error('KYC application disappeared inside its own transaction');
      return row;
    },
    async listApplications(filter) {
      if (filter.hostIds !== undefined && filter.hostIds.length === 0) return { rows: [], total: 0 };
      const { total } = await applicationsMatching(filter).aggregate((a) => ({ total: a.count() }));
      const rows = await applicationsMatching(filter)
        .select(...APPLICATION_COLUMNS)
        .orderBy([
          (a) => (filter.sort === 'submittedAt' ? a.submittedAt.asc({ nulls: 'last' }) : a.submittedAt.desc({ nulls: 'last' })),
          (a) => a.id.asc(),
        ])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async findHostIdsByOwnerName(query, limit) {
      const users = await User.select('id')
        .where((u) => u.name.ilike(likePattern(query)))
        .limit(limit)
        .all();
      if (users.length === 0) return [];
      const hosts = await HostProfile.select('id')
        .where((h) => h.userId.in(users.map((u) => u.id)))
        .all();
      return hosts.map((h) => h.id);
    },

    async listDocuments(hostId, { includeSuperseded = false } = {}) {
      const query = includeSuperseded
        ? HostVerificationDocument.where({ hostId })
        : HostVerificationDocument.where((d) => and(d.hostId.eq(hostId), d.supersededAt.isNull()));
      return query
        .select(...DOCUMENT_COLUMNS)
        .orderBy([(d) => d.createdAt.asc(), (d) => d.id.asc()])
        .all();
    },
    findDocument(id) {
      return HostVerificationDocument.select(...DOCUMENT_COLUMNS).where({ id }).first();
    },
    lockDocument(id) {
      return HostVerificationDocument.select(...DOCUMENT_COLUMNS).where({ id }).forNoKeyUpdate().first();
    },
    async listDocumentsNeedingScan(limit) {
      return HostVerificationDocument.select(...DOCUMENT_COLUMNS)
        .where((d) => and(d.scanStatus.in(['PENDING_SCAN', 'SCANNING', 'SCAN_FAILED']), d.supersededAt.isNull()))
        .orderBy([(d) => d.scanStartedAt.asc({ nulls: 'first' }), (d) => d.createdAt.asc()])
        .limit(limit)
        .all();
    },
    async countDocumentsByScanStatus() {
      const groups = await HostVerificationDocument.groupBy('scanStatus').aggregate((a) => ({ total: a.count() }));
      return Object.fromEntries(groups.map((g) => [g.scanStatus, g.total]));
    },
    findDocumentByStorageKey(storageKey) {
      return HostVerificationDocument.select(...DOCUMENT_COLUMNS).where({ storageKey }).first();
    },
    insertDocument(values) {
      return HostVerificationDocument.select(...DOCUMENT_COLUMNS).create(values);
    },
    async updateDocument(id, values) {
      const row = await HostVerificationDocument.where({ id }).select(...DOCUMENT_COLUMNS).update(values);
      if (row === null) throw new Error('KYC document disappeared inside its own transaction');
      return row;
    },
    async deleteDocument(id) {
      await HostVerificationDocument.where({ id }).deleteAndCount();
    },

    async appendAudit(entry) {
      await HostKycAuditEvent.create({
        applicationId: entry.applicationId,
        documentId: entry.documentId ?? null,
        actorUserId: entry.actorUserId,
        actorRole: entry.actorRole,
        action: entry.action,
        reason: entry.reason ?? null,
        metadata: entry.metadata ?? null,
      });
    },
    async countAudit(actorUserId, action, since) {
      const { total } = await HostKycAuditEvent.where((e) =>
        and(e.actorUserId.eq(actorUserId), e.action.eq(action), e.createdAt.gte(since)),
      ).aggregate((a) => ({ total: a.count() }));
      return total;
    },
    async listAudit(applicationId) {
      const rows = await HostKycAuditEvent.select(...AUDIT_COLUMNS)
        .where({ applicationId })
        .orderBy([(e) => e.createdAt.asc(), (e) => e.id.asc()])
        .all();
      return rows.map((row) => ({ ...row, metadata: (row.metadata ?? null) as KycAuditMetadata | null }));
    },
  };
}

export const prismaKycStore: KycStore = {
  transaction(fn) {
    return db.transaction((tx) => fn(prismaKycTx(tx)));
  },
};
