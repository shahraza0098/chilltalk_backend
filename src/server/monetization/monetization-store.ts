import { db } from '@/prisma/db';
import type { AdminAuditEntry, AdminAuditValues } from '@/server/admin/admin-audit';
import type { HostFacts } from '@/server/discovery/discovery-rules';
import { loadHostFacts, type DiscoveryOwner, type Queryable } from '@/server/discovery/discovery-store';
import type { MonetizationStatus } from '@/server/hosts/host-store';
import type { StoredQualification } from '@/server/qualification/qualification-store';

/**
 * Persistence for monetization decisions (`HostMonetization`). Decisions lock every row their
 * conditions read (host profile, its user, KYC, qualification, monetization) so a concurrent
 * suspension, KYC reopen or second decision cannot slip between the check and the write.
 */

export type StoredMonetization = {
  id: string;
  hostId: string;
  status: MonetizationStatus;
  version: number;
  requestedAt: Date | null;
  decidedAt: Date | null;
  /** User.id of the deciding admin. Internal: never returned to the host. */
  decidedBy: string | null;
  decisionReason: string | null;
  activatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MonetizationWrite = Pick<
  StoredMonetization,
  'status' | 'version' | 'requestedAt' | 'decidedAt' | 'decidedBy' | 'decisionReason' | 'activatedAt'
>;

export type MonetizationAuditRecord = { id: string; action: string; actorId: string; oldValues: AdminAuditValues | null; newValues: AdminAuditValues | null; createdAt: Date };

export interface MonetizationTx {
  lockUser(userId: string): Promise<DiscoveryOwner | null>;
  /** Locks the host profile, its user and its KYC application, then returns the host's facts; null if no such host. */
  lockHostFacts(hostId: string): Promise<HostFacts | null>;
  /** The host's qualification row, row-locked, or null. */
  lockQualification(hostId: string): Promise<StoredQualification | null>;
  lockMonetization(hostId: string): Promise<StoredMonetization | null>;
  /** Fails with a unique violation if the host already has a row. */
  insertMonetization(hostId: string, values: MonetizationWrite): Promise<StoredMonetization>;
  updateMonetization(id: string, values: MonetizationWrite): Promise<StoredMonetization>;
  appendAudit(entry: AdminAuditEntry): Promise<void>;
}

export interface MonetizationStore {
  transaction<T>(fn: (tx: MonetizationTx) => Promise<T>): Promise<T>;
  find(hostId: string): Promise<StoredMonetization | null>;
  list(filter: { statuses: MonetizationStatus[]; limit: number; offset: number }): Promise<{ rows: StoredMonetization[]; total: number }>;
  /** AdminAuditLog entries for this host's monetization, oldest first. */
  listHistory(hostId: string): Promise<MonetizationAuditRecord[]>;
}

const COLUMNS = [
  'id',
  'hostId',
  'status',
  'version',
  'requestedAt',
  'decidedAt',
  'decidedBy',
  'decisionReason',
  'activatedAt',
  'createdAt',
  'updatedAt',
] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Exported for database smoke checks; application code goes through `prismaMonetizationStore`. */
export function prismaMonetizationTx(tx: PrismaTx): MonetizationTx {
  const { User, HostProfile, HostKycApplication, HostQualification, HostMonetization, AdminAuditLog } = tx.orm.public;
  return {
    lockUser(userId) {
      return User.select('id', 'role', 'status', 'deletedAt').where({ id: userId }).forNoKeyUpdate().first();
    },
    async lockHostFacts(hostId) {
      const profile = await HostProfile.select('id', 'userId').where({ id: hostId }).forNoKeyUpdate().first();
      if (profile === null) return null;
      await User.select('id').where({ id: profile.userId }).forNoKeyUpdate().first();
      await HostKycApplication.select('id').where({ hostId }).forNoKeyUpdate().first();
      return (await loadHostFacts(tx as unknown as Queryable, [hostId])).get(hostId) ?? null;
    },
    async lockQualification(hostId) {
      const row = await HostQualification.select('id', 'hostId', 'requiredSeconds', 'completedSeconds', 'status', 'startedAt', 'completedAt')
        .where({ hostId })
        .forNoKeyUpdate()
        .first();
      if (row === null) return null;
      const status = row.status === 'QUALIFICATION_COMPLETED' || row.status === 'QUALIFYING' ? row.status : 'NOT_STARTED';
      return { ...row, status };
    },
    lockMonetization(hostId) {
      return HostMonetization.select(...COLUMNS).where({ hostId }).forNoKeyUpdate().first();
    },
    insertMonetization(hostId, values) {
      return HostMonetization.select(...COLUMNS).create({ hostId, ...values });
    },
    async updateMonetization(id, values) {
      const row = await HostMonetization.where({ id }).select(...COLUMNS).update(values);
      if (row === null) throw new Error('Host monetization disappeared inside its own transaction');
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
  };
}

/** Read queries over a client or a transaction. */
export function prismaMonetizationQueries(q: Queryable): Omit<MonetizationStore, 'transaction'> {
  return {
    find(hostId) {
      return q.orm.public.HostMonetization.select(...COLUMNS).where({ hostId }).first();
    },
    async list(filter) {
      const { HostMonetization } = q.orm.public;
      const matching = () => HostMonetization.where((m) => m.status.in(filter.statuses));
      const { total } = await matching().aggregate((a) => ({ total: a.count() }));
      const rows = await matching()
        .select(...COLUMNS)
        .orderBy([(m) => m.requestedAt.asc({ nulls: 'last' }), (m) => m.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async listHistory(hostId) {
      const rows = await q.orm.public.AdminAuditLog.select('id', 'adminId', 'action', 'oldValues', 'newValues', 'createdAt')
        .where({ entityType: 'HostMonetization', entityId: hostId })
        .orderBy([(e) => e.createdAt.asc(), (e) => e.id.asc()])
        .all();
      return rows.map((row) => ({
        id: row.id,
        action: row.action,
        actorId: row.adminId,
        oldValues: (row.oldValues ?? null) as AdminAuditValues | null,
        newValues: (row.newValues ?? null) as AdminAuditValues | null,
        createdAt: row.createdAt,
      }));
    },
  };
}

export const prismaMonetizationStore: MonetizationStore = {
  ...prismaMonetizationQueries(db),
  transaction(fn) {
    return db.transaction((tx) => fn(prismaMonetizationTx(tx)));
  },
};
