import type { StoredUser, UserStore, UserTx, UserWrite } from '../user-store';

/**
 * Test double for `UserStore` that mirrors the database guarantees the sync logic relies on:
 * unique `clerkUserId` / `email` / `phone`, serialized transactions (standing in for row
 * locks) and rollback when the transaction callback throws.
 */
export class InMemoryUserStore implements UserStore {
  private rows = new Map<string, StoredUser>();
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  /** When set, the next transaction throws this error before running. */
  failNextTransaction: Error | null = null;

  all(): StoredUser[] {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }

  /** Test-only direct write, standing in for changes made outside the app (e.g. by an operator). */
  patch(id: string, values: Partial<StoredUser>): void {
    const row = this.rows.get(id);
    if (!row) throw new Error(`No user ${id}`);
    Object.assign(row, values);
  }

  seed(values: Partial<StoredUser> & Pick<StoredUser, 'clerkUserId'>): StoredUser {
    const row: StoredUser = {
      id: `user_${this.nextId++}`,
      name: 'Seeded User',
      email: null,
      phone: null,
      dateOfBirth: null,
      ageVerifiedAt: null,
      role: 'CUSTOMER',
      status: 'PENDING',
      clerkUpdatedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      ...values,
    };
    assertUnique([...this.rows.values(), row]);
    this.rows.set(row.id, row);
    return { ...row };
  }

  async findByClerkId(clerkUserId: string): Promise<StoredUser | null> {
    const row = [...this.rows.values()].find((r) => r.clerkUserId === clerkUserId);
    return row ? { ...row } : null;
  }

  transaction<T>(fn: (tx: UserTx) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      if (this.failNextTransaction) {
        const error = this.failNextTransaction;
        this.failNextTransaction = null;
        throw error;
      }
      const working = new Map([...this.rows].map(([id, row]) => [id, { ...row }]));
      const result = await fn(this.txOver(working));
      assertUnique([...working.values()]);
      this.rows = working;
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private txOver(rows: Map<string, StoredUser>): UserTx {
    const byClerkId = (clerkUserId: string) => [...rows.values()].find((r) => r.clerkUserId === clerkUserId);
    return {
      lockByClerkId: async (clerkUserId) => {
        const row = byClerkId(clerkUserId);
        return row ? { ...row } : null;
      },
      insertIfAbsent: async (clerkUserId, name) => {
        const existing = byClerkId(clerkUserId);
        if (existing) return { ...existing };
        const row: StoredUser = {
          id: `user_${this.nextId++}`,
          clerkUserId,
          name,
          email: null,
          phone: null,
          dateOfBirth: null,
          ageVerifiedAt: null,
          role: 'CUSTOMER',
          status: 'PENDING',
          clerkUpdatedAt: null,
          deletedAt: null,
          createdAt: new Date(),
        };
        rows.set(row.id, row);
        return { ...row };
      },
      releaseIdentifiers: async (clerkUserId, { email, phone }) => {
        let released = 0;
        for (const row of rows.values()) {
          if (row.clerkUserId === clerkUserId) continue;
          if (email !== null && row.email === email) {
            row.email = null;
            released++;
          }
          if (phone !== null && row.phone === phone) {
            row.phone = null;
            released++;
          }
        }
        return released;
      },
      update: async (id: string, values: UserWrite) => {
        const row = rows.get(id);
        if (!row) throw new Error(`No user ${id}`);
        Object.assign(row, values);
        assertUnique([...rows.values()]);
        return { ...row };
      },
    };
  }
}

function assertUnique(rows: StoredUser[]): void {
  for (const column of ['clerkUserId', 'email', 'phone'] as const) {
    const seen = new Set<string>();
    for (const row of rows) {
      const value = row[column];
      if (value === null) continue;
      if (seen.has(value)) throw new Error(`unique violation on User.${column}`);
      seen.add(value);
    }
  }
}
