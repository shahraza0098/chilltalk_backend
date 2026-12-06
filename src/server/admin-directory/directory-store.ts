import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { HostVerificationStatus, MonetizationStatus } from '@/server/hosts/host-store';
import type { KycStatus } from '@/server/kyc/kyc-store';
import type { UserRole, UserStatus } from '@/server/users/user-store';

/**
 * Read-only queries for the admin directory: users (with a host-profile summary), their calls, and
 * the two audit trails (AdminAuditLog and the KYC audit events). Nothing here writes.
 */

export type DirectoryUser = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  dateOfBirth: Date | null;
  ageVerifiedAt: Date | null;
  role: UserRole;
  status: UserStatus;
  deletedAt: Date | null;
  createdAt: Date;
  hostProfile: { id: string; verificationStatus: HostVerificationStatus; isApproved: boolean } | null;
};

export type UserSearchKind = 'id' | 'email' | 'phone' | 'name';

export type UserListFilter = {
  search?: { kind: UserSearchKind; term: string };
  statuses?: UserStatus[];
  role?: UserRole;
  /** `host`: has a host profile; `customer`: has none. */
  kind?: 'host' | 'customer';
  sort: 'createdAt' | '-createdAt' | 'name';
  limit: number;
  offset: number;
};

export type HostSummaryRow = {
  hostId: string;
  verificationStatus: HostVerificationStatus;
  isApproved: boolean;
  applicationSubmittedAt: Date | null;
  applicationReviewedAt: Date | null;
  discoveryHiddenAt: Date | null;
  totalRatings: number;
  averageRating: string;
  kyc: { id: string; status: KycStatus } | null;
  monetization: { status: MonetizationStatus } | null;
};

export type CallRow = {
  id: string;
  customerId: string;
  hostId: string;
  callType: string;
  status: string;
  billingMode: string;
  requestedAt: Date;
  durationSeconds: number;
  totalChargedCoins: bigint;
  endReason: string | null;
};

export type AdminAuditRow = {
  id: string;
  adminId: string;
  action: string;
  entityType: string;
  entityId: string;
  oldValues: unknown;
  newValues: unknown;
  createdAt: Date;
};

export type KycAuditRow = {
  id: string;
  applicationId: string;
  documentId: string | null;
  actorUserId: string;
  actorRole: string;
  action: string;
  reason: string | null;
  metadata: unknown;
  createdAt: Date;
};

export type AuditFilter = {
  actions?: string[];
  actorId?: string;
  entityType?: string;
  /** AdminAuditLog: entityId; KYC trail: the KYC application id. */
  entityId?: string;
  from?: Date;
  /** Exclusive. */
  to?: Date;
  limit: number;
  offset: number;
};

export interface DirectoryStore {
  listUsers(filter: UserListFilter): Promise<{ rows: DirectoryUser[]; total: number }>;
  findUser(id: string): Promise<DirectoryUser | null>;
  findHostSummary(userId: string): Promise<HostSummaryRow | null>;
  /** Calls the user made as a customer or received as a host, newest first, plus totals. */
  listCalls(userId: string, hostId: string | null, limit: number): Promise<{ rows: CallRow[]; asCustomer: number; asHost: number }>;
  listAdminAudit(filter: AuditFilter): Promise<{ rows: AdminAuditRow[]; total: number }>;
  listKycAudit(filter: AuditFilter): Promise<{ rows: KycAuditRow[]; total: number }>;
  /** Display names for user ids (actors), for the ids that exist. */
  findNames(ids: string[]): Promise<Map<string, { name: string; role: UserRole }>>;
}

const USER_FIELDS = ['id', 'name', 'email', 'phone', 'dateOfBirth', 'ageVerifiedAt', 'role', 'status', 'deletedAt', 'createdAt'] as const;
const CALL_FIELDS = ['id', 'customerId', 'hostId', 'callType', 'status', 'billingMode', 'requestedAt', 'durationSeconds', 'totalChargedCoins', 'endReason'] as const;

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export const prismaDirectoryStore: DirectoryStore = {
  async listUsers(filter) {
    const { User } = db.orm.public;
    const matching = () =>
      User.where((u) =>
        and(
          filter.search === undefined
            ? u.id.isNotNull()
            : filter.search.kind === 'id'
              ? or(u.id.eq(filter.search.term), u.clerkUserId.eq(filter.search.term))
              : filter.search.kind === 'email'
                ? u.email.ilike(escapeLike(filter.search.term))
                : filter.search.kind === 'phone'
                  ? u.phone.eq(filter.search.term)
                  : u.name.ilike(`%${escapeLike(filter.search.term)}%`),
          filter.statuses === undefined ? u.status.isNotNull() : u.status.in(filter.statuses),
          filter.role === undefined ? u.role.isNotNull() : u.role.eq(filter.role),
          filter.kind === undefined ? u.id.isNotNull() : filter.kind === 'host' ? u.hostProfile.some() : u.hostProfile.none(),
        ),
      );
    const { total } = await matching().aggregate((a) => ({ total: a.count() }));
    const ordered =
      filter.sort === 'name'
        ? matching().orderBy([(u) => u.name.asc(), (u) => u.id.asc()])
        : filter.sort === 'createdAt'
          ? matching().orderBy([(u) => u.createdAt.asc(), (u) => u.id.asc()])
          : matching().orderBy([(u) => u.createdAt.desc(), (u) => u.id.asc()]);
    const rows = await ordered
      .select(...USER_FIELDS)
      .include('hostProfile', (h) => h.select('id', 'verificationStatus', 'isApproved'))
      .limit(filter.limit)
      .offset(filter.offset)
      .all();
    return { rows, total };
  },

  async findUser(id) {
    return db.orm.public.User.select(...USER_FIELDS)
      .include('hostProfile', (h) => h.select('id', 'verificationStatus', 'isApproved'))
      .where({ id })
      .first();
  },

  async findHostSummary(userId) {
    const host = await db.orm.public.HostProfile.select(
      'id',
      'verificationStatus',
      'isApproved',
      'applicationSubmittedAt',
      'applicationReviewedAt',
      'discoveryHiddenAt',
      'totalRatings',
      'averageRating',
    )
      .include('kycApplication', (k) => k.select('id', 'status'))
      .include('monetization', (m) => m.select('status'))
      .where({ userId })
      .first();
    if (host === null) return null;
    return {
      hostId: host.id,
      verificationStatus: host.verificationStatus,
      isApproved: host.isApproved,
      applicationSubmittedAt: host.applicationSubmittedAt,
      applicationReviewedAt: host.applicationReviewedAt,
      discoveryHiddenAt: host.discoveryHiddenAt,
      totalRatings: host.totalRatings,
      averageRating: String(host.averageRating),
      kyc: host.kycApplication,
      monetization: host.monetization,
    };
  },

  async listCalls(userId, hostId, limit) {
    const { CallSession } = db.orm.public;
    const mine = () => CallSession.where((c) => (hostId === null ? c.customerId.eq(userId) : or(c.customerId.eq(userId), c.hostId.eq(hostId))));
    const rows = await mine()
      .select(...CALL_FIELDS)
      .orderBy([(c) => c.requestedAt.desc(), (c) => c.id.asc()])
      .limit(limit)
      .all();
    const { asCustomer } = await CallSession.where((c) => c.customerId.eq(userId)).aggregate((a) => ({ asCustomer: a.count() }));
    const asHost = hostId === null ? 0 : (await CallSession.where((c) => c.hostId.eq(hostId)).aggregate((a) => ({ n: a.count() }))).n;
    return { rows, asCustomer, asHost };
  },

  async listAdminAudit(filter) {
    const { AdminAuditLog } = db.orm.public;
    const matching = () =>
      AdminAuditLog.where((e) =>
        and(
          filter.actions === undefined ? e.action.isNotNull() : e.action.in(filter.actions),
          filter.actorId === undefined ? e.adminId.isNotNull() : e.adminId.eq(filter.actorId),
          filter.entityType === undefined ? e.entityType.isNotNull() : e.entityType.eq(filter.entityType),
          filter.entityId === undefined ? e.entityId.isNotNull() : e.entityId.eq(filter.entityId),
          filter.from === undefined ? e.createdAt.isNotNull() : e.createdAt.gte(filter.from),
          filter.to === undefined ? e.createdAt.isNotNull() : e.createdAt.lt(filter.to),
        ),
      );
    const { total } = await matching().aggregate((a) => ({ total: a.count() }));
    const rows = await matching()
      .select('id', 'adminId', 'action', 'entityType', 'entityId', 'oldValues', 'newValues', 'createdAt')
      .orderBy([(e) => e.createdAt.desc(), (e) => e.id.desc()])
      .limit(filter.limit)
      .offset(filter.offset)
      .all();
    return { rows, total };
  },

  async listKycAudit(filter) {
    const { HostKycAuditEvent } = db.orm.public;
    const matching = () =>
      HostKycAuditEvent.where((e) =>
        and(
          filter.actions === undefined ? e.action.isNotNull() : e.action.in(filter.actions as never[]),
          filter.actorId === undefined ? e.actorUserId.isNotNull() : e.actorUserId.eq(filter.actorId),
          filter.entityId === undefined ? e.applicationId.isNotNull() : e.applicationId.eq(filter.entityId),
          filter.from === undefined ? e.createdAt.isNotNull() : e.createdAt.gte(filter.from),
          filter.to === undefined ? e.createdAt.isNotNull() : e.createdAt.lt(filter.to),
        ),
      );
    const { total } = await matching().aggregate((a) => ({ total: a.count() }));
    const rows = await matching()
      .select('id', 'applicationId', 'documentId', 'actorUserId', 'actorRole', 'action', 'reason', 'metadata', 'createdAt')
      .orderBy([(e) => e.createdAt.desc(), (e) => e.id.desc()])
      .limit(filter.limit)
      .offset(filter.offset)
      .all();
    return { rows, total };
  },

  async findNames(ids) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await db.orm.public.User.select('id', 'name', 'role').where((u) => u.id.in(unique)).all();
    return new Map(rows.map((r) => [r.id, { name: r.name, role: r.role }]));
  },
};
