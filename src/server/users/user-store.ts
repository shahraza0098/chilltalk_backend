import { and } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';

/**
 * Persistence port for the user module. The sync and profile logic is written against
 * these primitives so it can be tested with an in-memory store; the Prisma
 * implementation below keeps each primitive to a single query.
 */

export type UserRole = 'CUSTOMER' | 'ADMIN';
export type UserStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';

export type StoredUser = {
  id: string;
  clerkUserId: string;
  name: string;
  email: string | null;
  phone: string | null;
  dateOfBirth: Date | null;
  ageVerifiedAt: Date | null;
  role: UserRole;
  status: UserStatus;
  clerkUpdatedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
};

/** Columns this module is allowed to write. Role, ids and verification fields are deliberately absent. */
export type UserWrite = Partial<
  Pick<StoredUser, 'name' | 'email' | 'phone' | 'dateOfBirth' | 'status' | 'clerkUpdatedAt' | 'deletedAt'>
>;

export interface UserTx {
  /** Returns the user for this Clerk id, row-locked until the transaction ends, or null. */
  lockByClerkId(clerkUserId: string): Promise<StoredUser | null>;
  /**
   * Inserts a minimal row for this Clerk id unless one exists, and returns the (locked) row.
   * Safe under concurrency: a parallel insert for the same Clerk id resolves to that row.
   */
  insertIfAbsent(clerkUserId: string, name: string): Promise<StoredUser>;
  /** Clears `email` / `phone` on rows that belong to other Clerk users. Returns rows changed. */
  releaseIdentifiers(clerkUserId: string, identifiers: { email: string | null; phone: string | null }): Promise<number>;
  update(id: string, values: UserWrite): Promise<StoredUser>;
}

export interface UserStore {
  findByClerkId(clerkUserId: string): Promise<StoredUser | null>;
  transaction<T>(fn: (tx: UserTx) => Promise<T>): Promise<T>;
}

export const USER_COLUMNS = [
  'id',
  'clerkUserId',
  'name',
  'email',
  'phone',
  'dateOfBirth',
  'ageVerifiedAt',
  'role',
  'status',
  'clerkUpdatedAt',
  'deletedAt',
  'createdAt',
] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function prismaUserTx(tx: PrismaTx): UserTx {
  const users = tx.orm.public.User;
  return {
    lockByClerkId(clerkUserId) {
      // FOR NO KEY UPDATE: blocks concurrent writes to this row without blocking inserts of
      // rows that reference it (payments, calls, ...).
      return users.select(...USER_COLUMNS).where({ clerkUserId }).forNoKeyUpdate().first();
    },
    insertIfAbsent(clerkUserId, name) {
      return users
        .select(...USER_COLUMNS)
        .upsert({ create: { clerkUserId, name }, update: {}, conflictOn: { clerkUserId } });
    },
    async releaseIdentifiers(clerkUserId, { email, phone }) {
      let released = 0;
      if (email !== null) {
        released += await users
          .where((u) => and(u.email.eq(email), u.clerkUserId.neq(clerkUserId)))
          .updateAndCount({ email: null });
      }
      if (phone !== null) {
        released += await users
          .where((u) => and(u.phone.eq(phone), u.clerkUserId.neq(clerkUserId)))
          .updateAndCount({ phone: null });
      }
      return released;
    },
    async update(id, values) {
      const row = await users.where({ id }).select(...USER_COLUMNS).update(values);
      if (row === null) throw new Error('User row disappeared inside its own transaction');
      return row;
    },
  };
}

export const prismaUserStore: UserStore = {
  findByClerkId(clerkUserId) {
    return db.orm.public.User.select(...USER_COLUMNS).where({ clerkUserId }).first();
  },
  transaction(fn) {
    return db.transaction((tx) => fn(prismaUserTx(tx)));
  },
};
