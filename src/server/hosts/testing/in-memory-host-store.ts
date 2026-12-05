import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type {
  HostCategoryRef,
  HostOwner,
  HostStore,
  HostTx,
  MonetizationStatus,
  StoredHostProfile,
  StoredHostRevision,
  StoredProfileImage,
} from '../host-store';

type CategoryRow = HostCategoryRef & { isActive: boolean };
type Link = { hostId: string; categoryId: string };

type State = {
  profiles: Map<string, StoredHostProfile>;
  links: Link[];
  monetization: Map<string, MonetizationStatus>;
  revisions: Map<string, StoredHostRevision>;
  images: Map<string, StoredProfileImage>;
};

function uniqueViolation(constraint: string): Error {
  return Object.assign(new Error('duplicate key value violates unique constraint'), { sqlState: '23505', constraint });
}

function copyState(state: State): State {
  return {
    profiles: new Map([...state.profiles].map(([id, row]) => [id, { ...row, languages: [...row.languages] }])),
    links: state.links.map((link) => ({ ...link })),
    monetization: new Map(state.monetization),
    revisions: new Map([...state.revisions].map(([id, row]) => [id, { ...row }])),
    images: new Map([...state.images].map(([id, row]) => [id, { ...row }])),
  };
}

/**
 * Test double for `HostStore` that mirrors the database guarantees the host logic relies on:
 * one profile per user (unique `userId`), one link per host and category, serialized
 * transactions (standing in for row locks) and rollback when the callback throws.
 * Owners are read from the shared `InMemoryUserStore`.
 */
export class InMemoryHostStore implements HostStore {
  private state: State = { profiles: new Map(), links: [], monetization: new Map(), revisions: new Map(), images: new Map() };
  private categories = new Map<string, CategoryRow>();
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  /** When set, the next transaction throws this error before running. */
  failNextTransaction: Error | null = null;

  constructor(
    private readonly users: InMemoryUserStore,
    /** Optional clock for row timestamps; without it rows are stamped from a fixed date. */
    private readonly clock?: () => Date,
  ) {}

  profiles(): StoredHostProfile[] {
    return [...this.state.profiles.values()].map((row) => ({ ...row, languages: [...row.languages] }));
  }

  profileOf(userId: string): StoredHostProfile | undefined {
    return this.profiles().find((row) => row.userId === userId);
  }

  /** The host's categories that are active, by name (what discovery shows). */
  activeCategoriesOf(hostId: string): HostCategoryRef[] {
    return this.state.links
      .filter((link) => link.hostId === hostId)
      .map((link) => this.categories.get(link.categoryId))
      .filter((row): row is CategoryRow => row !== undefined && row.isActive)
      .map(({ id, name, slug }) => ({ id, name, slug }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  categoryIdsOf(hostId: string): string[] {
    return this.state.links.filter((link) => link.hostId === hostId).map((link) => link.categoryId).sort();
  }

  seedCategory(values: Partial<CategoryRow> & Pick<CategoryRow, 'id' | 'name'>): CategoryRow {
    const row: CategoryRow = { slug: values.id, isActive: true, ...values };
    this.categories.set(row.id, row);
    return { ...row };
  }

  seedProfile(values: Partial<StoredHostProfile> & Pick<StoredHostProfile, 'userId'>, categoryIds: string[] = []): StoredHostProfile {
    if (this.profileOf(values.userId)) throw uniqueViolation('HostProfile_userId_key');
    const row: StoredHostProfile = {
      id: `host${this.nextId++}`,
      bio: null,
      profileImage: null,
      gender: null,
      languages: [],
      verificationStatus: 'NOT_SUBMITTED',
      isApproved: false,
      averageRating: '0',
      totalRatings: 0,
      applicationSubmittedAt: values.verificationStatus && values.verificationStatus !== 'NOT_SUBMITTED' ? new Date('2026-01-01T00:00:00.000Z') : null,
      applicationReviewedAt: null,
      applicationReviewedBy: null,
      applicationDecisionReason: null,
      applicationVersion: values.verificationStatus && values.verificationStatus !== 'NOT_SUBMITTED' ? 1 : 0,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      ...values,
    };
    this.state.profiles.set(row.id, row);
    for (const categoryId of categoryIds) this.state.links.push({ hostId: row.id, categoryId });
    return { ...row };
  }

  /** Test-only direct write, standing in for changes made by other modules (e.g. admin review). */
  patchProfile(id: string, values: Partial<StoredHostProfile>): void {
    const row = this.state.profiles.get(id);
    if (!row) throw new Error(`No host profile ${id}`);
    Object.assign(row, values);
  }

  images(): StoredProfileImage[] {
    return [...this.state.images.values()].map((row) => ({ ...row }));
  }

  revisions(): StoredHostRevision[] {
    return [...this.state.revisions.values()].map((row) => ({ ...row }));
  }

  /** Test-only direct write to a revision, standing in for admin decisions. */
  patchRevision(id: string, values: Partial<StoredHostRevision>): void {
    const row = this.state.revisions.get(id);
    if (!row) throw new Error(`No revision ${id}`);
    Object.assign(row, values);
  }

  setMonetizationStatus(hostId: string, status: MonetizationStatus): void {
    this.state.monetization.set(hostId, status);
  }

  transaction<T>(fn: (tx: HostTx) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      if (this.failNextTransaction) {
        const error = this.failNextTransaction;
        this.failNextTransaction = null;
        throw error;
      }
      const working = copyState(this.state);
      const result = await fn(this.txOver(working));
      this.state = working;
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private txOver(state: State): HostTx {
    const byUser = (userId: string) => [...state.profiles.values()].find((row) => row.userId === userId);
    const copy = (row: StoredHostProfile): StoredHostProfile => ({ ...row, languages: [...row.languages] });
    const tick = () =>
      this.clock ? new Date(this.clock().getTime() + this.nextId++) : new Date(Date.parse('2026-11-21T00:00:00.000Z') + this.nextId++ * 1000);
    return {
      lockOwner: async (userId): Promise<HostOwner | null> => {
        const user = this.users.all().find((row) => row.id === userId);
        if (!user) return null;
        return { id: user.id, name: user.name, status: user.status, dateOfBirth: user.dateOfBirth, deletedAt: user.deletedAt };
      },
      findProfile: async (userId) => {
        const row = byUser(userId);
        return row ? copy(row) : null;
      },
      insertProfile: async (userId, values) => {
        if (!this.users.all().some((row) => row.id === userId)) throw new Error('foreign key violation on HostProfile.userId');
        if (byUser(userId)) throw uniqueViolation('HostProfile_userId_key');
        const now = tick();
        const row: StoredHostProfile = {
          id: `host${this.nextId++}`,
          userId,
          ...values,
          languages: [...values.languages],
          isApproved: false,
          averageRating: '0',
          totalRatings: 0,
          applicationReviewedAt: null,
          applicationReviewedBy: null,
          applicationDecisionReason: null,
          createdAt: now,
          updatedAt: now,
        };
        state.profiles.set(row.id, row);
        return copy(row);
      },
      updateProfile: async (id, values) => {
        const row = state.profiles.get(id);
        if (!row) throw new Error(`No host profile ${id}`);
        Object.assign(row, values, { updatedAt: tick() });
        return copy(row);
      },
      findActiveCategories: async (ids) =>
        ids.flatMap((id) => {
          const row = this.categories.get(id);
          return row?.isActive ? [{ id: row.id, name: row.name, slug: row.slug }] : [];
        }),
      replaceCategories: async (hostId, categoryIds) => {
        for (const categoryId of categoryIds) {
          if (!this.categories.has(categoryId)) throw new Error('foreign key violation on HostCategory.categoryId');
        }
        state.links = [
          ...state.links.filter((link) => link.hostId !== hostId),
          ...categoryIds.map((categoryId) => ({ hostId, categoryId })),
        ];
      },
      listCategories: async (hostId) =>
        state.links
          .filter((link) => link.hostId === hostId)
          .map((link) => this.categories.get(link.categoryId))
          .filter((row): row is CategoryRow => row !== undefined)
          .map(({ id, name, slug }) => ({ id, name, slug }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      findMonetizationStatus: async (hostId) => state.monetization.get(hostId) ?? null,
      insertProfileImage: async (values) => {
        if ([...state.images.values()].some((i) => i.storageKey === values.storageKey)) {
          throw Object.assign(new Error('duplicate key value'), { sqlState: '23505' });
        }
        const row: StoredProfileImage = { id: `img${this.nextId++}`, ...values, createdAt: tick() };
        state.images.set(row.id, row);
        return { ...row };
      },
      findProfileImage: async (id) => {
        const row = state.images.get(id);
        return row ? { ...row } : null;
      },
      countProfileImagesSince: async (hostId, since) =>
        [...state.images.values()].filter((i) => i.hostId === hostId && i.createdAt >= since).length,
      findLatestRevision: async (hostId) => {
        const rows = [...state.revisions.values()]
          .filter((r) => r.hostId === hostId && r.supersededAt === null)
          .sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime() || b.id.localeCompare(a.id));
        return rows[0] ? { ...rows[0] } : null;
      },
      findPendingRevision: async (hostId) => {
        const row = [...state.revisions.values()].find((r) => r.hostId === hostId && r.status === 'PENDING' && r.supersededAt === null);
        return row ? { ...row } : null;
      },
      insertRevision: async (values) => {
        const row: StoredHostRevision = {
          id: `rev${this.nextId++}`,
          ...values,
          languages: [...values.languages],
          categoryIds: [...values.categoryIds],
          reviewedAt: null,
          reviewedBy: null,
          decisionReason: null,
          supersededAt: null,
          createdAt: values.submittedAt,
        };
        state.revisions.set(row.id, row);
        return { ...row };
      },
      supersedeOpenRevisions: async (hostId, at) => {
        for (const row of state.revisions.values()) {
          if (row.hostId === hostId && row.supersededAt === null && (row.status === 'PENDING' || row.status === 'REJECTED')) {
            row.supersededAt = at;
          }
        }
      },
    };
  }
}
