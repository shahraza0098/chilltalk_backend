import { and, not } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { StoredUser } from '@/server/users/user-store';

/**
 * Persistence port for the host module. The application and profile logic is written against
 * these primitives so it can be tested with an in-memory store; the Prisma implementation
 * below keeps each primitive to one or two queries.
 */

export type HostVerificationStatus =
  | 'NOT_SUBMITTED'
  | 'PENDING'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  /** Used by KYC only; a host application never takes this status. */
  | 'RESUBMISSION_REQUIRED';
/** The admin monetization decision (HostMonetization.status); null when the host never requested review. */
export type MonetizationStatus = 'PENDING_REVIEW' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED';

/** The user columns host logic needs: identity, display name and account standing. */
export type HostOwner = Pick<StoredUser, 'id' | 'name' | 'status' | 'dateOfBirth' | 'deletedAt'>;

export type StoredHostProfile = {
  id: string;
  userId: string;
  bio: string | null;
  profileImage: string | null;
  gender: string | null;
  languages: readonly string[];
  verificationStatus: HostVerificationStatus;
  isApproved: boolean;
  /** Decimal string, e.g. "4.75". */
  averageRating: string;
  totalRatings: number;
  applicationSubmittedAt: Date | null;
  applicationReviewedAt: Date | null;
  /** User.id of the admin who made the latest decision. Internal: never returned to the host. */
  applicationReviewedBy: string | null;
  applicationDecisionReason: string | null;
  applicationVersion: number;
  createdAt: Date;
  updatedAt: Date;
};

export type HostCategoryRef = { id: string; name: string; slug: string };

/** Columns the owner may edit. */
export type HostProfileFields = {
  bio: string;
  profileImage: string | null;
  gender: string | null;
  languages: readonly string[];
};

/**
 * Columns this module is allowed to write. Approval, ratings, presence and every admin- or
 * system-controlled column are deliberately absent; the only status it may set is the
 * submission itself (`PENDING`).
 */
export type HostProfileWrite = Partial<HostProfileFields> & {
  /** The only status the host module may set: (re)submission for review. */
  verificationStatus?: 'PENDING';
  applicationSubmittedAt?: Date;
  applicationVersion?: number;
  // A resubmission clears the previous decision (its history stays in AdminAuditLog); the host
  // module can only clear these, never set them.
  applicationReviewedAt?: null;
  applicationReviewedBy?: null;
  applicationDecisionReason?: null;
};

export interface HostTx {
  /** Returns the user, row-locked until the transaction ends, or null. */
  lockOwner(userId: string): Promise<HostOwner | null>;
  /** Returns the user's host profile, or null. `lock` row-locks it until the transaction ends. */
  findProfile(userId: string, options?: { lock?: boolean }): Promise<StoredHostProfile | null>;
  /** Inserts a submitted application. Fails with a unique violation if the user already has a profile. */
  insertProfile(
    userId: string,
    values: HostProfileFields & { verificationStatus: 'PENDING'; applicationSubmittedAt: Date; applicationVersion: number },
  ): Promise<StoredHostProfile>;
  updateProfile(id: string, values: HostProfileWrite): Promise<StoredHostProfile>;
  /** Returns the subset of `ids` that name active categories. */
  findActiveCategories(ids: string[]): Promise<HostCategoryRef[]>;
  /** Makes the host's categories exactly `categoryIds`. */
  replaceCategories(hostId: string, categoryIds: string[]): Promise<void>;
  listCategories(hostId: string): Promise<HostCategoryRef[]>;
  findMonetizationStatus(hostId: string): Promise<MonetizationStatus | null>;

  /** The host's newest revision that was not superseded, whatever its status, or null. */
  findLatestRevision(hostId: string): Promise<StoredHostRevision | null>;
  /** The host's pending (undecided, not superseded) revision, or null. */
  findPendingRevision(hostId: string): Promise<StoredHostRevision | null>;
  insertRevision(values: HostRevisionInsert): Promise<StoredHostRevision>;
  /** Retires the host's pending and rejected revisions (replaced or withdrawn); approved ones stay. */
  supersedeOpenRevisions(hostId: string, at: Date): Promise<void>;

  insertProfileImage(values: ProfileImageInsert): Promise<StoredProfileImage>;
  findProfileImage(id: string): Promise<StoredProfileImage | null>;
  /** Images the host stored since `since`; used to rate-limit uploads. */
  countProfileImagesSince(hostId: string, since: Date): Promise<number>;
}

/** A verified, cleaned, malware-scanned profile photo in the private profile-image bucket. */
export type StoredProfileImage = {
  id: string;
  hostId: string;
  /** Server-chosen object key; never overwritten. */
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  scanEngine: string | null;
  createdAt: Date;
};

export type ProfileImageInsert = Omit<StoredProfileImage, 'id' | 'createdAt'>;

const IMAGE_COLUMNS = ['id', 'hostId', 'storageKey', 'mimeType', 'sizeBytes', 'sha256', 'scanEngine', 'createdAt'] as const;

/** Moderated profile fields: what a revision proposes and what approval publishes. */
export const MODERATED_FIELDS = ['bio', 'profileImage', 'gender', 'languages', 'categoryIds'] as const;
export type ModeratedField = (typeof MODERATED_FIELDS)[number];

export type HostRevisionContent = {
  bio: string | null;
  profileImage: string | null;
  gender: string | null;
  languages: readonly string[];
  categoryIds: readonly string[];
};

export type StoredHostRevision = HostRevisionContent & {
  id: string;
  hostId: string;
  status: HostVerificationStatus;
  changedFields: readonly string[];
  submittedAt: Date;
  reviewedAt: Date | null;
  /** User.id of the reviewing admin. Internal: never returned to the host. */
  reviewedBy: string | null;
  decisionReason: string | null;
  supersededAt: Date | null;
  createdAt: Date;
};

export type HostRevisionInsert = HostRevisionContent & {
  hostId: string;
  status: 'PENDING';
  changedFields: string[];
  submittedAt: Date;
};

export const REVISION_COLUMNS = [
  'id',
  'hostId',
  'status',
  'bio',
  'profileImage',
  'gender',
  'languages',
  'categoryIds',
  'changedFields',
  'submittedAt',
  'reviewedAt',
  'reviewedBy',
  'decisionReason',
  'supersededAt',
  'createdAt',
] as const;

export interface HostStore {
  transaction<T>(fn: (tx: HostTx) => Promise<T>): Promise<T>;
}

export const PROFILE_COLUMNS = [
  'id',
  'userId',
  'bio',
  'profileImage',
  'gender',
  'languages',
  'verificationStatus',
  'isApproved',
  'averageRating',
  'totalRatings',
  'applicationSubmittedAt',
  'applicationReviewedAt',
  'applicationReviewedBy',
  'applicationDecisionReason',
  'applicationVersion',
  'createdAt',
  'updatedAt',
] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function byName(a: HostCategoryRef, b: HostCategoryRef): number {
  return a.name.localeCompare(b.name);
}

/** Exported for database smoke checks; application code goes through `prismaHostStore`. */
export function prismaHostTx(tx: PrismaTx): HostTx {
  const { User, HostProfile, Category, HostCategory, HostMonetization, HostProfileRevision, HostProfileImage } = tx.orm.public;
  return {
    lockOwner(userId) {
      // FOR NO KEY UPDATE serializes host writes for this user without blocking inserts of rows
      // that reference the user (the host profile itself, payments, calls, ...).
      return User.select('id', 'name', 'status', 'dateOfBirth', 'deletedAt').where({ id: userId }).forNoKeyUpdate().first();
    },
    findProfile(userId, { lock = false } = {}) {
      const query = HostProfile.select(...PROFILE_COLUMNS).where({ userId });
      return lock ? query.forNoKeyUpdate().first() : query.first();
    },
    insertProfile(userId, values) {
      return HostProfile.select(...PROFILE_COLUMNS).create({ userId, ...values });
    },
    async updateProfile(id, values) {
      const row = await HostProfile.where({ id }).select(...PROFILE_COLUMNS).update(values);
      if (row === null) throw new Error('Host profile disappeared inside its own transaction');
      return row;
    },
    async findActiveCategories(ids) {
      if (ids.length === 0) return [];
      return Category.select('id', 'name', 'slug')
        .where((c) => and(c.id.in(ids), c.isActive.eq(true)))
        .all();
    },
    async replaceCategories(hostId, categoryIds) {
      if (categoryIds.length === 0) {
        await HostCategory.where({ hostId }).deleteAndCount();
        return;
      }
      await HostCategory.where((hc) => and(hc.hostId.eq(hostId), not(hc.categoryId.in(categoryIds)))).deleteAndCount();
      const kept = new Set((await HostCategory.select('categoryId').where({ hostId }).all()).map((row) => row.categoryId));
      for (const categoryId of categoryIds) {
        if (!kept.has(categoryId)) await HostCategory.create({ hostId, categoryId });
      }
    },
    async listCategories(hostId) {
      const links = await HostCategory.select('categoryId').where({ hostId }).all();
      if (links.length === 0) return [];
      const categories = await Category.select('id', 'name', 'slug')
        .where((c) => c.id.in(links.map((link) => link.categoryId)))
        .all();
      return categories.sort(byName);
    },
    findLatestRevision(hostId) {
      return HostProfileRevision.select(...REVISION_COLUMNS)
        .where((r) => and(r.hostId.eq(hostId), r.supersededAt.isNull()))
        .orderBy([(r) => r.submittedAt.desc(), (r) => r.id.desc()])
        .first();
    },
    findPendingRevision(hostId) {
      return HostProfileRevision.select(...REVISION_COLUMNS)
        .where((r) => and(r.hostId.eq(hostId), r.status.eq('PENDING'), r.supersededAt.isNull()))
        .first();
    },
    insertRevision(values) {
      return HostProfileRevision.select(...REVISION_COLUMNS).create({
        ...values,
        languages: [...values.languages],
        categoryIds: [...values.categoryIds],
      });
    },
    async supersedeOpenRevisions(hostId, at) {
      await HostProfileRevision.where((r) =>
        and(r.hostId.eq(hostId), r.supersededAt.isNull(), r.status.in(['PENDING', 'REJECTED'])),
      ).updateAndCount({ supersededAt: at });
    },
    insertProfileImage(values) {
      return HostProfileImage.select(...IMAGE_COLUMNS).create(values);
    },
    findProfileImage(id) {
      return HostProfileImage.select(...IMAGE_COLUMNS).where({ id }).first();
    },
    async countProfileImagesSince(hostId, since) {
      const { total } = await HostProfileImage.where((i) => and(i.hostId.eq(hostId), i.createdAt.gte(since))).aggregate((a) => ({
        total: a.count(),
      }));
      return total;
    },
    async findMonetizationStatus(hostId) {
      const row = await HostMonetization.select('status').where({ hostId }).first();
      return row?.status ?? null;
    },
  };
}

export const prismaHostStore: HostStore = {
  transaction(fn) {
    return db.transaction((tx) => fn(prismaHostTx(tx)));
  },
};
