import type { AdminAuditEntry } from '@/server/admin/admin-audit';
import type { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import type { StoredHostProfile, StoredHostRevision } from '@/server/hosts/host-store';
import type { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import type { InMemoryKycStore } from '@/server/kyc/testing/in-memory-kyc-store';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { HostReviewStore, HostReviewTx, ReviewApplicant } from '../host-review-store';

/**
 * Test double for `HostReviewStore` over the in-memory user, host, KYC and admin-audit stores.
 * Transactions are serialized (standing in for row locks). Every write is buffered and applied only
 * when the callback succeeds, so a failed decision leaves nothing behind.
 */
export class InMemoryHostReviewStore implements HostReviewStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** When set, the next transaction throws this error before running. */
  failNextTransaction: Error | null = null;

  constructor(
    private readonly users: InMemoryUserStore,
    private readonly hosts: InMemoryHostStore,
    private readonly kyc: InMemoryKycStore,
    private readonly audit: InMemoryAdminAuditStore,
  ) {}

  transaction<T>(fn: (tx: HostReviewTx) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      if (this.failNextTransaction) {
        const error = this.failNextTransaction;
        this.failNextTransaction = null;
        throw error;
      }
      const profilePatches = new Map<string, Partial<StoredHostProfile>>();
      const revisionPatches = new Map<string, Partial<StoredHostRevision>>();
      const categoryReplacements = new Map<string, string[]>();
      const supersedes: Array<{ hostId: string; at: Date }> = [];
      const audits: AdminAuditEntry[] = [];

      const profiles = (): StoredHostProfile[] =>
        this.hosts.profiles().map((p) => ({ ...p, ...profilePatches.get(p.id) }));
      const revisions = (): StoredHostRevision[] =>
        this.hosts.revisions().map((r) => {
          const merged = { ...r, ...revisionPatches.get(r.id) };
          const superseded = supersedes.find(
            (s) => s.hostId === r.hostId && merged.supersededAt === null && (merged.status === 'PENDING' || merged.status === 'REJECTED'),
          );
          return superseded ? { ...merged, supersededAt: superseded.at } : merged;
        });
      const applicant = (userId: string): ReviewApplicant | null => {
        const u = this.users.all().find((row) => row.id === userId);
        if (!u) return null;
        const { id, clerkUserId, name, email, role, status, dateOfBirth, ageVerifiedAt, deletedAt, createdAt } = u;
        return { id, clerkUserId, name, email, role, status, dateOfBirth, ageVerifiedAt, deletedAt, createdAt };
      };
      const patchProfile = (hostId: string, values: Partial<StoredHostProfile>) => {
        profilePatches.set(hostId, { ...profilePatches.get(hostId), ...values });
        return profiles().find((p) => p.id === hostId)!;
      };

      const tx: HostReviewTx = {
        lockUser: async (userId) => applicant(userId),
        findUser: async (userId) => applicant(userId),
        findHost: async (hostId) => profiles().find((p) => p.id === hostId) ?? null,
        listHosts: async (filter) => {
          const matching = profiles().filter(
            (p) => filter.statuses.includes(p.verificationStatus) && (filter.hostIds === undefined || filter.hostIds.includes(p.id)),
          );
          const direction = filter.sort === 'submittedAt' ? 1 : -1;
          matching.sort((a, b) => {
            const x = a.applicationSubmittedAt?.getTime() ?? null;
            const y = b.applicationSubmittedAt?.getTime() ?? null;
            if (x === null || y === null) return x === y ? a.id.localeCompare(b.id) : x === null ? 1 : -1;
            return (x - y) * direction || a.id.localeCompare(b.id);
          });
          return { rows: matching.slice(filter.offset, filter.offset + filter.limit), total: matching.length };
        },
        searchHostIds: async (term, limit) => {
          const userIds = this.users
            .all()
            .filter((u) => u.clerkUserId === term || u.id === term || u.name.toLowerCase().includes(term.toLowerCase()))
            .map((u) => u.id);
          return profiles()
            .filter((p) => p.id === term || userIds.includes(p.userId))
            .slice(0, limit)
            .map((p) => p.id);
        },
        listCategories: async (hostId) => {
          const replaced = categoryReplacements.get(hostId);
          if (replaced) return this.hosts.transaction((h) => h.findActiveCategories(replaced));
          return this.hosts.transaction((h) => h.listCategories(hostId));
        },
        findKyc: async (hostId) => {
          const app = this.kyc.applicationOf(hostId);
          if (!app) return null;
          const { id, status, version, submissionCount, submittedAt, reviewedAt, decisionReason, requestedDocumentTypes } = app;
          return { id, status, version, submissionCount, submittedAt, reviewedAt, decisionReason, requestedDocumentTypes };
        },
        listKycDocuments: async (hostId) =>
          this.kyc
            .documents()
            .filter((d) => d.hostId === hostId && d.supersededAt === null)
            .map(({ id, documentType, status, scanStatus }) => ({ id, documentType, status, scanStatus })),
        recordDecision: async (hostId, decision) => patchProfile(hostId, decision),
        appendAudit: async (entry) => {
          audits.push(entry);
        },
        listReviewHistory: async (hostId) =>
          this.audit.entries
            .map((e, i) => ({ ...e, id: `audit${i + 1}` }))
            .filter((e) => e.entityType === 'HostProfile' && e.entityId === hostId),

        findRevision: async (id) => revisions().find((r) => r.id === id) ?? null,
        listRevisions: async (filter) => {
          const matching = revisions()
            .filter((r) => r.supersededAt === null && (filter.statuses as string[]).includes(r.status))
            .sort((a, b) => (a.submittedAt.getTime() - b.submittedAt.getTime()) * (filter.sort === 'submittedAt' ? 1 : -1) || a.id.localeCompare(b.id));
          return { rows: matching.slice(filter.offset, filter.offset + filter.limit), total: matching.length };
        },
        decideRevision: async (id, decision) => {
          revisionPatches.set(id, { ...revisionPatches.get(id), ...decision });
          return revisions().find((r) => r.id === id)!;
        },
        publishContent: async (hostId, content, applicationVersion) =>
          patchProfile(hostId, { ...content, languages: [...content.languages], applicationVersion }),
        replaceCategories: async (hostId, categoryIds) => {
          categoryReplacements.set(hostId, [...categoryIds]);
        },
        findActiveCategories: (ids) => this.hosts.transaction((h) => h.findActiveCategories(ids)),
        supersedeOpenRevisions: async (hostId, at) => {
          supersedes.push({ hostId, at });
        },
      };

      const result = await fn(tx);
      for (const [hostId, values] of profilePatches) this.hosts.patchProfile(hostId, values);
      for (const [id, values] of revisionPatches) this.hosts.patchRevision(id, values);
      for (const { hostId, at } of supersedes) await this.hosts.transaction((h) => h.supersedeOpenRevisions(hostId, at));
      for (const [hostId, ids] of categoryReplacements) await this.hosts.transaction((h) => h.replaceCategories(hostId, ids));
      for (const entry of audits) await this.audit.record(entry);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
