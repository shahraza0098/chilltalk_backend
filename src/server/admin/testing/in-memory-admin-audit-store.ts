import type { AdminAuditEntry, AdminAuditStore } from '../admin-audit';

export type RecordedAdminAudit = AdminAuditEntry & { createdAt: Date };

/** Test double for `AdminAuditStore`, timestamped with an injectable clock. */
export class InMemoryAdminAuditStore implements AdminAuditStore {
  readonly entries: RecordedAdminAudit[] = [];
  /** When set, the next `record` call throws this error. */
  failNextRecord: Error | null = null;

  constructor(private readonly clock: () => Date = () => new Date()) {}

  async record(entry: AdminAuditEntry): Promise<void> {
    if (this.failNextRecord) {
      const error = this.failNextRecord;
      this.failNextRecord = null;
      throw error;
    }
    this.entries.push({ ...entry, createdAt: this.clock() });
  }

  async countRecent(actorId: string, action: AdminAuditEntry['action'], since: Date): Promise<number> {
    return this.entries.filter((e) => e.actorId === actorId && e.action === action && e.createdAt >= since).length;
  }
}
