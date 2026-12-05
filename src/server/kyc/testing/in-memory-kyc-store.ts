import type { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type {
  KycHostProfile,
  KycStore,
  KycTx,
  KycUser,
  StoredKycApplication,
  StoredKycAuditEvent,
  StoredKycDocument,
} from '../kyc-store';

type State = {
  applications: Map<string, StoredKycApplication>;
  documents: Map<string, StoredKycDocument>;
  audit: StoredKycAuditEvent[];
};

function copyState(state: State): State {
  return {
    applications: new Map([...state.applications].map(([id, row]) => [id, { ...row, requestedDocumentTypes: [...row.requestedDocumentTypes] }])),
    documents: new Map([...state.documents].map(([id, row]) => [id, { ...row }])),
    audit: state.audit.map((event) => ({ ...event })),
  };
}

/**
 * Test double for `KycStore` mirroring the database guarantees the KYC logic relies on: one
 * application per host, unique document storage keys, serialized transactions (standing in for
 * row locks) and rollback when the callback throws. Users and host profiles are read from the
 * shared in-memory user and host stores.
 */
export class InMemoryKycStore implements KycStore {
  private state: State = { applications: new Map(), documents: new Map(), audit: [] };
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private tick = 0;
  /** When set, the next transaction throws this error before running. */
  failNextTransaction: Error | null = null;

  constructor(
    private readonly users: InMemoryUserStore,
    private readonly hosts: InMemoryHostStore,
    /** Stands in for the database's now(); a 1 ms tick per row keeps ordering deterministic. */
    private readonly clock: () => Date = () => new Date('2026-11-22T00:00:00.000Z'),
  ) {}

  applications(): StoredKycApplication[] {
    return [...this.state.applications.values()].map((row) => ({ ...row }));
  }
  applicationOf(hostId: string): StoredKycApplication | undefined {
    return this.applications().find((row) => row.hostId === hostId);
  }
  documents(): StoredKycDocument[] {
    return [...this.state.documents.values()].map((row) => ({ ...row }));
  }
  audit(): StoredKycAuditEvent[] {
    return this.state.audit.map((event) => ({ ...event }));
  }

  transaction<T>(fn: (tx: KycTx) => Promise<T>): Promise<T> {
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

  private stamp(): Date {
    return new Date(this.clock().getTime() + ++this.tick);
  }

  private user(userId: string): KycUser | null {
    const row = this.users.all().find((u) => u.id === userId);
    return row
      ? { id: row.id, name: row.name, role: row.role, status: row.status, dateOfBirth: row.dateOfBirth, deletedAt: row.deletedAt }
      : null;
  }

  private profile(predicate: (p: KycHostProfile) => boolean): KycHostProfile | null {
    const row = this.hosts
      .profiles()
      .map(({ id, userId, verificationStatus, isApproved }) => ({ id, userId, verificationStatus, isApproved }))
      .find(predicate);
    return row ?? null;
  }

  private txOver(state: State): KycTx {
    const copyApp = (row: StoredKycApplication) => ({ ...row, requestedDocumentTypes: [...row.requestedDocumentTypes] });
    const byHost = (hostId: string) => [...state.applications.values()].find((row) => row.hostId === hostId);
    return {
      lockUser: async (userId) => this.user(userId),
      findUser: async (userId) => this.user(userId),
      findHostProfileByUserId: async (userId) => this.profile((p) => p.userId === userId),
      findHostProfile: async (hostId) => this.profile((p) => p.id === hostId),

      ensureApplication: async (hostId) => {
        const existing = byHost(hostId);
        if (existing) return copyApp(existing);
        if (!this.profile((p) => p.id === hostId)) throw new Error('foreign key violation on HostKycApplication.hostId');
        const at = this.stamp();
        const row: StoredKycApplication = {
          id: `kycapp${this.nextId++}`,
          hostId,
          status: 'NOT_SUBMITTED',
          version: 0,
          submissionCount: 0,
          submittedAt: null,
          reviewedAt: null,
          reviewedBy: null,
          decisionReason: null,
          requestedDocumentTypes: [],
          createdAt: at,
          updatedAt: at,
        };
        state.applications.set(row.id, row);
        return copyApp(row);
      },
      findApplicationByHost: async (hostId) => {
        const row = byHost(hostId);
        return row ? copyApp(row) : null;
      },
      findApplication: async (id) => {
        const row = state.applications.get(id);
        return row ? copyApp(row) : null;
      },
      lockApplication: async (id) => {
        const row = state.applications.get(id);
        return row ? copyApp(row) : null;
      },
      updateApplication: async (id, values) => {
        const row = state.applications.get(id);
        if (!row) throw new Error(`No KYC application ${id}`);
        Object.assign(row, values, { updatedAt: this.stamp() });
        return copyApp(row);
      },
      listApplications: async (filter) => {
        const matching = [...state.applications.values()].filter(
          (row) =>
            filter.statuses.includes(row.status) &&
            (filter.hostIds === undefined || filter.hostIds.includes(row.hostId)) &&
            (filter.id === undefined || row.id === filter.id || row.hostId === filter.id),
        );
        const direction = filter.sort === 'submittedAt' ? 1 : -1;
        matching.sort((a, b) => {
          if (a.submittedAt === null || b.submittedAt === null) {
            return a.submittedAt === b.submittedAt ? a.id.localeCompare(b.id) : a.submittedAt === null ? 1 : -1;
          }
          return (a.submittedAt.getTime() - b.submittedAt.getTime()) * direction || a.id.localeCompare(b.id);
        });
        return { rows: matching.slice(filter.offset, filter.offset + filter.limit).map(copyApp), total: matching.length };
      },
      findHostIdsByOwnerName: async (query, limit) => {
        const userIds = this.users
          .all()
          .filter((u) => u.name.toLowerCase().includes(query.toLowerCase()))
          .slice(0, limit)
          .map((u) => u.id);
        return this.hosts
          .profiles()
          .filter((p) => userIds.includes(p.userId))
          .map((p) => p.id);
      },

      listDocuments: async (hostId, { includeSuperseded = false } = {}) =>
        [...state.documents.values()]
          .filter((d) => d.hostId === hostId && (includeSuperseded || d.supersededAt === null))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((d) => ({ ...d })),
      findDocument: async (id) => {
        const row = state.documents.get(id);
        return row ? { ...row } : null;
      },
      lockDocument: async (id) => {
        const row = state.documents.get(id);
        return row ? { ...row } : null;
      },
      listDocumentsNeedingScan: async (limit) =>
        [...state.documents.values()]
          .filter((d) => ['PENDING_SCAN', 'SCANNING', 'SCAN_FAILED'].includes(d.scanStatus) && d.supersededAt === null)
          .sort((a, b) => (a.scanStartedAt?.getTime() ?? -Infinity) - (b.scanStartedAt?.getTime() ?? -Infinity) || a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, limit)
          .map((d) => ({ ...d })),
      countDocumentsByScanStatus: async () => {
        const counts: Partial<Record<string, number>> = {};
        for (const d of state.documents.values()) counts[d.scanStatus] = (counts[d.scanStatus] ?? 0) + 1;
        return counts;
      },
      findDocumentByStorageKey: async (storageKey) => {
        const row = [...state.documents.values()].find((d) => d.storageKey === storageKey);
        return row ? { ...row } : null;
      },
      insertDocument: async (values) => {
        if ([...state.documents.values()].some((d) => d.storageKey === values.storageKey)) {
          throw Object.assign(new Error('duplicate key value'), { sqlState: '23505' });
        }
        const row: StoredKycDocument = {
          id: `kycdoc${this.nextId++}`,
          reviewedBy: null,
          reviewedAt: null,
          remarks: null,
          submittedAt: null,
          supersededAt: null,
          scanAttempts: 0,
          scanStartedAt: null,
          scannedAt: null,
          scanEngine: null,
          scanDetail: null,
          createdAt: this.stamp(),
          ...values,
        };
        state.documents.set(row.id, row);
        return { ...row };
      },
      updateDocument: async (id, values) => {
        const row = state.documents.get(id);
        if (!row) throw new Error(`No KYC document ${id}`);
        Object.assign(row, values);
        return { ...row };
      },
      deleteDocument: async (id) => {
        state.documents.delete(id);
      },

      appendAudit: async (entry) => {
        if (!state.applications.has(entry.applicationId)) throw new Error('foreign key violation on HostKycAuditEvent.applicationId');
        state.audit.push({
          id: `kycevt${this.nextId++}`,
          applicationId: entry.applicationId,
          documentId: entry.documentId ?? null,
          actorUserId: entry.actorUserId,
          actorRole: entry.actorRole,
          action: entry.action,
          reason: entry.reason ?? null,
          metadata: entry.metadata ?? null,
          createdAt: this.stamp(),
        });
      },
      countAudit: async (actorUserId, action, since) =>
        state.audit.filter((e) => e.actorUserId === actorUserId && e.action === action && e.createdAt >= since).length,
      listAudit: async (applicationId) =>
        state.audit.filter((e) => e.applicationId === applicationId).map((e) => ({ ...e })),
    };
  }
}
