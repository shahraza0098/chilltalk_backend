import { beforeEach, describe, expect, it } from 'vitest';
import { snapshotFromClerkUser } from './clerk-user';
import { clerkUser } from './testing/fixtures';
import { InMemoryUserStore } from './testing/in-memory-user-store';
import { DELETED_USER_NAME, deleteClerkUser, syncClerkUser } from './user-sync';

const T1 = Date.parse('2026-11-01T10:00:00.000Z');
const T2 = Date.parse('2026-11-01T11:00:00.000Z');

describe('syncClerkUser', () => {
  let store: InMemoryUserStore;
  beforeEach(() => {
    store = new InMemoryUserStore();
  });

  it('creates the user on first delivery', async () => {
    const { outcome, user } = await syncClerkUser(store, snapshotFromClerkUser(clerkUser()));
    expect(outcome).toBe('applied');
    expect(user).toMatchObject({ clerkUserId: 'user_clerk_1', name: 'Asha Rao', email: 'asha@example.com', status: 'PENDING', role: 'CUSTOMER' });
    expect(store.all()).toHaveLength(1);
  });

  it('is idempotent for duplicate deliveries', async () => {
    const snapshot = snapshotFromClerkUser(clerkUser());
    await syncClerkUser(store, snapshot);
    await syncClerkUser(store, snapshot);
    expect(store.all()).toHaveLength(1);
  });

  it('creates exactly one user for concurrent duplicate deliveries', async () => {
    const snapshot = snapshotFromClerkUser(clerkUser());
    await Promise.all([syncClerkUser(store, snapshot), syncClerkUser(store, snapshot), syncClerkUser(store, snapshot)]);
    expect(store.all()).toHaveLength(1);
  });

  it('applies newer updates and skips deliveries older than the stored snapshot', async () => {
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ firstName: 'New', updatedAt: T2 })));
    const late = await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ firstName: 'Old', updatedAt: T1 })));
    expect(late.outcome).toBe('stale');
    expect(store.all()[0]?.name).toBe('New Rao');
  });

  it('follows a changed primary email and clears a removed one', async () => {
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ updatedAt: T1 })));
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ email: 'new@example.com', updatedAt: T2 })));
    expect(store.all()[0]?.email).toBe('new@example.com');
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ email: null, updatedAt: T2 + 1 })));
    expect(store.all()[0]?.email).toBeNull();
  });

  it('takes over a verified email still held by a stale row instead of failing on the unique index', async () => {
    store.seed({ clerkUserId: 'user_clerk_old', email: 'asha@example.com' });
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser()));
    const byClerkId = Object.fromEntries(store.all().map((u) => [u.clerkUserId, u.email]));
    expect(byClerkId).toEqual({ user_clerk_old: null, user_clerk_1: 'asha@example.com' });
  });

  it('never touches role, status, date of birth or age verification', async () => {
    store.seed({
      clerkUserId: 'user_clerk_1',
      role: 'ADMIN',
      status: 'ACTIVE',
      dateOfBirth: new Date('1990-05-01T00:00:00.000Z'),
      ageVerifiedAt: new Date('2026-02-01T00:00:00.000Z'),
    });
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser()));
    expect(store.all()[0]).toMatchObject({
      role: 'ADMIN',
      status: 'ACTIVE',
      dateOfBirth: new Date('1990-05-01T00:00:00.000Z'),
      ageVerifiedAt: new Date('2026-02-01T00:00:00.000Z'),
    });
  });
});

describe('deleteClerkUser', () => {
  let store: InMemoryUserStore;
  beforeEach(() => {
    store = new InMemoryUserStore();
  });

  it('keeps the row but removes personal data and blocks the account', async () => {
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ phone: '+919876543210' })));
    const now = new Date('2026-11-02T00:00:00.000Z');
    expect(await deleteClerkUser(store, 'user_clerk_1', now)).toBe('deleted');
    expect(store.all()).toEqual([
      expect.objectContaining({
        clerkUserId: 'user_clerk_1',
        name: DELETED_USER_NAME,
        email: null,
        phone: null,
        dateOfBirth: null,
        status: 'BLOCKED',
        deletedAt: now,
      }),
    ]);
  });

  it('is idempotent for duplicate deletion deliveries', async () => {
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser()));
    const first = new Date('2026-11-02T00:00:00.000Z');
    await deleteClerkUser(store, 'user_clerk_1', first);
    expect(await deleteClerkUser(store, 'user_clerk_1', new Date('2026-11-03T00:00:00.000Z'))).toBe('already_deleted');
    expect(store.all()[0]?.deletedAt).toEqual(first);
  });

  it('ignores updates delivered after the deletion', async () => {
    await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ updatedAt: T1 })));
    await deleteClerkUser(store, 'user_clerk_1');
    const late = await syncClerkUser(store, snapshotFromClerkUser(clerkUser({ updatedAt: T2 })));
    expect(late.outcome).toBe('ignored_deleted');
    expect(store.all()[0]).toMatchObject({ name: DELETED_USER_NAME, email: null });
  });

  it('leaves a tombstone when the deletion arrives before the creation', async () => {
    expect(await deleteClerkUser(store, 'user_clerk_1')).toBe('deleted');
    const late = await syncClerkUser(store, snapshotFromClerkUser(clerkUser()));
    expect(late.outcome).toBe('ignored_deleted');
    expect(store.all()).toHaveLength(1);
    expect(store.all()[0]).toMatchObject({ email: null, status: 'BLOCKED' });
  });
});
