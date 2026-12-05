import { db } from '@/prisma/db';
import type { AdminAuditEntry } from '@/server/admin/admin-audit';
import type { DiscoveryOwner, Queryable } from '@/server/discovery/discovery-store';
import type { PricingVersion } from './pricing-rules';

/** Persistence for the append-only `PricingVersion` table. Versions are never updated or deleted. */

export type PricingVersionInsert = Omit<PricingVersion, 'id' | 'createdAt'>;

export interface PricingTx {
  lockUser(userId: string): Promise<DiscoveryOwner | null>;
  /** The highest version number, whether or not it is in effect yet. */
  findLatest(): Promise<PricingVersion | null>;
  /** Fails with a unique violation if `version` already exists. */
  insert(values: PricingVersionInsert): Promise<PricingVersion>;
  appendAudit(entry: AdminAuditEntry): Promise<void>;
}

export interface PricingStore {
  /** The version in effect at `at`: the latest `effectiveFrom` not after `at`. */
  findCurrent(at: Date): Promise<PricingVersion | null>;
  /** Newest first. */
  listVersions(limit: number): Promise<PricingVersion[]>;
  transaction<T>(fn: (tx: PricingTx) => Promise<T>): Promise<T>;
}

const COLUMNS = [
  'id',
  'version',
  'audioCoinsPerMinute',
  'videoCoinsPerMinute',
  'coinValuePaise',
  'platformCommissionBps',
  'billingIntervalSeconds',
  'effectiveFrom',
  'createdBy',
  'reason',
  'createdAt',
] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Exported for database smoke checks; application code goes through `prismaPricingStore`. */
export function prismaPricingTx(tx: PrismaTx): PricingTx {
  const { User, PricingVersion: Versions, AdminAuditLog } = tx.orm.public;
  return {
    lockUser(userId) {
      return User.select('id', 'role', 'status', 'deletedAt').where({ id: userId }).forNoKeyUpdate().first();
    },
    findLatest() {
      return Versions.select(...COLUMNS)
        .orderBy((v) => v.version.desc())
        .first();
    },
    insert(values) {
      return Versions.select(...COLUMNS).create(values);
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
export function prismaPricingQueries(q: Queryable): Omit<PricingStore, 'transaction'> {
  return {
    findCurrent(at) {
      return q.orm.public.PricingVersion.select(...COLUMNS)
        .where((v) => v.effectiveFrom.lte(at))
        .orderBy([(v) => v.effectiveFrom.desc(), (v) => v.version.desc()])
        .first();
    },
    async listVersions(limit) {
      return q.orm.public.PricingVersion.select(...COLUMNS)
        .orderBy((v) => v.version.desc())
        .limit(limit)
        .all();
    },
  };
}

export const prismaPricingStore: PricingStore = {
  ...prismaPricingQueries(db),
  transaction(fn) {
    return db.transaction((tx) => fn(prismaPricingTx(tx)));
  },
};
