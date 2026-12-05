import { logger } from '@/lib/logger';
import type { ClerkUserSnapshot } from './clerk-user';
import type { StoredUser, UserStore } from './user-store';

export const DELETED_USER_NAME = 'Deleted user';

export type SyncOutcome =
  /** The snapshot was written (also when it repeats what is already stored). */
  | 'applied'
  /** A newer Clerk snapshot is already stored; this delivery arrived late. */
  | 'stale'
  /** The user was deleted; deletion is terminal and later snapshots are ignored. */
  | 'ignored_deleted';

export type DeleteOutcome = 'deleted' | 'already_deleted';

function isStale(row: StoredUser, snapshot: ClerkUserSnapshot): boolean {
  return row.clerkUpdatedAt !== null && snapshot.clerkUpdatedAt.getTime() < row.clerkUpdatedAt.getTime();
}

/**
 * Mirrors a Clerk user into the database. Idempotent and safe under duplicate, concurrent
 * and out-of-order deliveries:
 *  - the row is created at most once (unique `clerkUserId` + insert-if-absent),
 *  - the row is locked while the snapshot is compared and written,
 *  - snapshots older than the stored `clerkUpdatedAt` are skipped,
 *  - a deleted user is never re-created or updated.
 */
export async function syncClerkUser(
  store: UserStore,
  snapshot: ClerkUserSnapshot,
): Promise<{ outcome: SyncOutcome; user: StoredUser }> {
  return store.transaction(async (tx) => {
    const row =
      (await tx.lockByClerkId(snapshot.clerkUserId)) ??
      (await tx.insertIfAbsent(snapshot.clerkUserId, snapshot.name));

    if (row.deletedAt !== null) return { outcome: 'ignored_deleted', user: row };
    if (isStale(row, snapshot)) return { outcome: 'stale', user: row };

    // Clerk only lets one user hold a verified identifier. If another row still has it, that
    // user changed or lost it without our seeing the event, so the stored copy is out of date.
    const released = await tx.releaseIdentifiers(snapshot.clerkUserId, snapshot);
    if (released > 0) {
      logger.warn('Released identifiers held by another user row', { clerkUserId: snapshot.clerkUserId, released });
    }

    const user = await tx.update(row.id, {
      name: snapshot.name,
      email: snapshot.email,
      phone: snapshot.phone,
      clerkUpdatedAt: snapshot.clerkUpdatedAt,
    });
    return { outcome: 'applied', user };
  });
}

/**
 * Handles a Clerk deletion. The row is kept because payments, ledgers and calls reference it,
 * but personal data is removed and the account is blocked. A deletion that arrives before
 * the creation event leaves a tombstone so the late creation cannot resurrect the user.
 */
export async function deleteClerkUser(
  store: UserStore,
  clerkUserId: string,
  now: Date = new Date(),
): Promise<DeleteOutcome> {
  return store.transaction(async (tx) => {
    const row = (await tx.lockByClerkId(clerkUserId)) ?? (await tx.insertIfAbsent(clerkUserId, DELETED_USER_NAME));
    if (row.deletedAt !== null) return 'already_deleted';

    await tx.update(row.id, {
      deletedAt: now,
      status: 'BLOCKED',
      name: DELETED_USER_NAME,
      email: null,
      phone: null,
      dateOfBirth: null,
    });
    return 'deleted';
  });
}
