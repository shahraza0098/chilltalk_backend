import type { AdminAuditEntry } from '@/server/admin/admin-audit';
import { DEFAULT_CALL_SETTINGS, isDiscoverable, type HostCallSettings, type HostFacts } from '@/server/discovery/discovery-rules';
import type { DiscoveryHiddenState, DiscoveryStore, DiscoveryTx } from '@/server/discovery/discovery-store';
import type { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import type { KycStatus } from '@/server/kyc/kyc-store';
import type { MonetizationStore, MonetizationTx, StoredMonetization } from '@/server/monetization/monetization-store';
import type { CallSettingsStore, CallSettingsTx } from '@/server/presence/call-settings-store';
import type { BillingMode, PricingVersion } from '@/server/pricing/pricing-rules';
import type { PricingStore, PricingTx } from '@/server/pricing/pricing-store';
import type {
  CallStatus,
  QualificationStore,
  QualificationTx,
  StoredConnectionEvent,
  StoredQualification,
  StoredQualificationEntry,
} from '@/server/qualification/qualification-store';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';

export type TestCall = {
  id: string;
  customerId: string;
  hostId: string;
  status: CallStatus;
  billingMode: BillingMode;
  isTest: boolean;
  connectedAt: Date | null;
  endedAt: Date | null;
};

export type RecordedAudit = AdminAuditEntry & { createdAt: Date };

type State = {
  kyc: Map<string, KycStatus>;
  hidden: Map<string, DiscoveryHiddenState>;
  settings: Map<string, HostCallSettings>;
  monetization: Map<string, StoredMonetization>;
  pricing: PricingVersion[];
  qualifications: Map<string, StoredQualification>;
  entries: StoredQualificationEntry[];
  events: StoredConnectionEvent[];
  calls: Map<string, TestCall>;
  blocks: { blockerId: string; blockedId: string }[];
  audit: RecordedAudit[];
};

function emptyState(): State {
  return {
    kyc: new Map(),
    hidden: new Map(),
    settings: new Map(),
    monetization: new Map(),
    pricing: [],
    qualifications: new Map(),
    entries: [],
    events: [],
    calls: new Map(),
    blocks: [],
    audit: [],
  };
}

function copyState(s: State): State {
  return {
    kyc: new Map(s.kyc),
    hidden: new Map([...s.hidden].map(([k, v]) => [k, { ...v }])),
    settings: new Map([...s.settings].map(([k, v]) => [k, { ...v }])),
    monetization: new Map([...s.monetization].map(([k, v]) => [k, { ...v }])),
    pricing: s.pricing.map((v) => ({ ...v })),
    qualifications: new Map([...s.qualifications].map(([k, v]) => [k, { ...v }])),
    entries: s.entries.map((e) => ({ ...e, flags: [...e.flags] })),
    events: s.events.map((e) => ({ ...e })),
    calls: new Map([...s.calls].map(([k, v]) => [k, { ...v }])),
    blocks: s.blocks.map((b) => ({ ...b })),
    audit: s.audit.map((a) => ({ ...a })),
  };
}

function uniqueViolation(): Error {
  return Object.assign(new Error('duplicate key value violates unique constraint'), { sqlState: '23505' });
}

/**
 * One in-memory test double for the Steps 9–13 stores (discovery, call settings, pricing,
 * qualification, monetization), over shared state. Users and host profiles come from the existing
 * in-memory user and host stores. Like the other doubles it serializes transactions (standing in
 * for row locks), rolls back when a callback throws, and enforces the unique keys the code relies
 * on (event keys, one entry per call, one monetization row per host, pricing version numbers).
 */
export class InMemoryMarketplace {
  private state = emptyState();
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  /** When set, the next transaction runs its callback, then throws this error instead of committing. */
  failNextCommit: Error | null = null;

  readonly discovery: DiscoveryStore;
  readonly callSettings: CallSettingsStore;
  readonly pricing: PricingStore;
  readonly qualification: QualificationStore;
  readonly monetization: MonetizationStore;

  constructor(
    private readonly users: InMemoryUserStore,
    private readonly hosts: InMemoryHostStore,
    private readonly clock: () => Date,
  ) {
    this.discovery = this.discoveryStore();
    this.callSettings = { transaction: (fn) => this.run((s) => fn(this.callSettingsTx(s))) };
    this.pricing = this.pricingStore();
    this.qualification = this.qualificationStore();
    this.monetization = this.monetizationStore();
  }

  // -------------------------------------------------------------------------
  // Test setup and inspection
  // -------------------------------------------------------------------------

  setKyc(hostId: string, status: KycStatus): void {
    this.state.kyc.set(hostId, status);
  }
  setHidden(hostId: string, hidden: boolean): void {
    if (hidden) this.state.hidden.set(hostId, { discoveryHiddenAt: this.clock(), discoveryHiddenBy: 'seed', discoveryHiddenReason: 'seeded' });
    else this.state.hidden.delete(hostId);
  }
  setSettings(hostId: string, settings: Partial<HostCallSettings>): void {
    this.state.settings.set(hostId, { ...(this.state.settings.get(hostId) ?? DEFAULT_CALL_SETTINGS), ...settings });
  }
  settingsOf(hostId: string): HostCallSettings | undefined {
    const s = this.state.settings.get(hostId);
    return s ? { ...s } : undefined;
  }
  block(blockerId: string, blockedId: string): void {
    this.state.blocks.push({ blockerId, blockedId });
  }
  seedMonetization(hostId: string, values: Partial<StoredMonetization> & Pick<StoredMonetization, 'status'>): StoredMonetization {
    const at = this.clock();
    const row: StoredMonetization = {
      id: `mon${this.nextId++}`,
      hostId,
      version: 1,
      requestedAt: at,
      decidedAt: null,
      decidedBy: null,
      decisionReason: null,
      activatedAt: null,
      createdAt: at,
      updatedAt: at,
      ...values,
    };
    this.state.monetization.set(hostId, row);
    this.hosts.setMonetizationStatus(hostId, row.status);
    return { ...row };
  }
  monetizationOf(hostId: string): StoredMonetization | undefined {
    const row = this.state.monetization.get(hostId);
    return row ? { ...row } : undefined;
  }
  seedQualification(hostId: string, values: Partial<StoredQualification>): StoredQualification {
    const row: StoredQualification = {
      id: `qual${this.nextId++}`,
      hostId,
      requiredSeconds: 3600,
      completedSeconds: 0,
      status: 'NOT_STARTED',
      startedAt: null,
      completedAt: null,
      ...values,
    };
    this.state.qualifications.set(hostId, row);
    return { ...row };
  }
  qualificationOf(hostId: string): StoredQualification | undefined {
    const row = this.state.qualifications.get(hostId);
    return row ? { ...row } : undefined;
  }
  entries(): StoredQualificationEntry[] {
    return this.state.entries.map((e) => ({ ...e, flags: [...e.flags] }));
  }
  events(): StoredConnectionEvent[] {
    return this.state.events.map((e) => ({ ...e }));
  }
  addCall(values: Partial<TestCall> & Pick<TestCall, 'customerId' | 'hostId'>): TestCall {
    const call: TestCall = {
      id: `call${this.nextId++}`,
      status: 'COMPLETED',
      billingMode: 'FREE_QUALIFICATION',
      isTest: false,
      connectedAt: null,
      endedAt: null,
      ...values,
    };
    this.state.calls.set(call.id, call);
    return { ...call };
  }
  /** Mirrors a call row written by another store (the call module's double) into the qualification view. */
  upsertCall(call: TestCall): void {
    this.state.calls.set(call.id, { ...call });
  }
  patchCall(id: string, values: Partial<TestCall>): void {
    Object.assign(this.state.calls.get(id)!, values);
  }
  pricingVersions(): PricingVersion[] {
    return this.state.pricing.map((v) => ({ ...v }));
  }
  audit(): RecordedAudit[] {
    return this.state.audit.map((a) => ({ ...a }));
  }
  /** A deep copy of all state, to assert that an operation changed nothing it should not. */
  snapshot(): string {
    return JSON.stringify(this.state, (_key, value) => (value instanceof Map ? [...value] : value));
  }

  // -------------------------------------------------------------------------
  // Transactions
  // -------------------------------------------------------------------------

  private run<T>(fn: (state: State) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const working = copyState(this.state);
      const result = await fn(working);
      if (this.failNextCommit) {
        const error = this.failNextCommit;
        this.failNextCommit = null;
        throw error;
      }
      this.state = working;
      for (const [hostId, row] of working.monetization) this.hosts.setMonetizationStatus(hostId, row.status);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private factsFrom(state: State, hostId: string): HostFacts | undefined {
    const profile = this.hosts.profiles().find((p) => p.id === hostId);
    if (!profile) return undefined;
    const owner = this.users.all().find((u) => u.id === profile.userId);
    if (!owner) return undefined;
    return {
      hostId: profile.id,
      userId: profile.userId,
      displayName: owner.name,
      ownerStatus: owner.status,
      ownerDeletedAt: owner.deletedAt,
      verificationStatus: profile.verificationStatus,
      isApproved: profile.isApproved,
      approvedAt: profile.applicationReviewedAt,
      kycStatus: state.kyc.get(hostId) ?? null,
      discoveryHiddenAt: state.hidden.get(hostId)?.discoveryHiddenAt ?? null,
      bio: profile.bio,
      languages: [...profile.languages],
      profileImage: profile.profileImage,
      monetizationStatus: state.monetization.get(hostId)?.status ?? null,
      settings: { ...(state.settings.get(hostId) ?? DEFAULT_CALL_SETTINGS) },
    };
  }

  private lockUser(userId: string) {
    const user = this.users.all().find((u) => u.id === userId);
    return user ? { id: user.id, role: user.role, status: user.status, deletedAt: user.deletedAt } : null;
  }

  private appendAudit(state: State, entry: AdminAuditEntry): void {
    state.audit.push({ ...entry, createdAt: this.clock() });
  }

  // -------------------------------------------------------------------------
  // Discovery
  // -------------------------------------------------------------------------

  private discoveryStore(): DiscoveryStore {
    const blocked = (state: State, a: string, b: string) =>
      state.blocks.some((x) => (x.blockerId === a && x.blockedId === b) || (x.blockerId === b && x.blockedId === a));
    return {
      search: async (filter) => {
        const state = this.state;
        const term = filter.q?.toLowerCase();
        const matches = this.hosts
          .profiles()
          .map((p) => this.factsFrom(state, p.id))
          .filter((f): f is HostFacts => f !== undefined && isDiscoverable(f))
          .filter((f) => f.userId !== filter.viewerUserId && !blocked(state, filter.viewerUserId, f.userId))
          .filter((f) => term === undefined || f.displayName.toLowerCase().includes(term))
          .filter((f) => filter.language === undefined || f.languages.includes(filter.language))
          .filter((f) => filter.categorySlug === undefined || this.hosts.activeCategoriesOf(f.hostId).some((c) => c.slug === filter.categorySlug))
          .filter((f) => filter.callType === undefined || (filter.callType === 'AUDIO' ? f.settings.audioEnabled : f.settings.videoEnabled))
          .filter((f) => filter.hostIds === undefined || filter.hostIds.includes(f.hostId))
          .filter((f) => !filter.acceptingCallsOnly || f.settings.acceptingCalls)
          .sort((a, b) =>
            filter.sort === 'name'
              ? a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase()) || a.hostId.localeCompare(b.hostId)
              : (b.approvedAt?.getTime() ?? -Infinity) - (a.approvedAt?.getTime() ?? -Infinity) || a.hostId.localeCompare(b.hostId),
          );
        return { hostIds: matches.slice(filter.offset, filter.offset + filter.limit).map((f) => f.hostId), total: matches.length };
      },
      loadFacts: async (hostIds) => {
        const result = new Map<string, HostFacts>();
        for (const id of hostIds) {
          const facts = this.factsFrom(this.state, id);
          if (facts) result.set(id, facts);
        }
        return result;
      },
      findHostIdByUser: async (userId) => this.hosts.profileOf(userId)?.id ?? null,
      listActiveCategories: async (hostIds) => new Map(hostIds.map((id) => [id, this.hosts.activeCategoriesOf(id)])),
      isBlockedBetween: async (a, b) => blocked(this.state, a, b),
      transaction: (fn) => this.run((state) => fn(this.discoveryTx(state))),
    };
  }

  private discoveryTx(state: State): DiscoveryTx {
    return {
      lockUser: async (userId) => this.lockUser(userId),
      lockHost: async (hostId) => {
        const profile = this.hosts.profiles().find((p) => p.id === hostId);
        if (!profile) return null;
        const hidden = state.hidden.get(hostId);
        return {
          id: profile.id,
          userId: profile.userId,
          discoveryHiddenAt: hidden?.discoveryHiddenAt ?? null,
          discoveryHiddenBy: hidden?.discoveryHiddenBy ?? null,
          discoveryHiddenReason: hidden?.discoveryHiddenReason ?? null,
        };
      },
      setDiscoveryHidden: async (hostId, values) => {
        if (values.discoveryHiddenAt === null) state.hidden.delete(hostId);
        else state.hidden.set(hostId, { ...values });
      },
      appendAudit: async (entry) => this.appendAudit(state, entry),
    };
  }

  // -------------------------------------------------------------------------
  // Call settings
  // -------------------------------------------------------------------------

  private callSettingsTx(state: State): CallSettingsTx {
    return {
      lockSettings: async (hostId) => {
        if (!state.settings.has(hostId)) state.settings.set(hostId, { ...DEFAULT_CALL_SETTINGS });
        return { ...state.settings.get(hostId)! };
      },
      saveSettings: async (hostId, settings) => {
        state.settings.set(hostId, { ...settings });
        return { ...settings };
      },
    };
  }

  // -------------------------------------------------------------------------
  // Pricing
  // -------------------------------------------------------------------------

  private pricingStore(): PricingStore {
    return {
      findCurrent: async (at) => {
        const current = this.state.pricing
          .filter((v) => v.effectiveFrom <= at)
          .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime() || b.version - a.version)[0];
        return current ? { ...current } : null;
      },
      listVersions: async (limit) => [...this.state.pricing].sort((a, b) => b.version - a.version).slice(0, limit).map((v) => ({ ...v })),
      transaction: (fn) => this.run((state) => fn(this.pricingTx(state))),
    };
  }

  private pricingTx(state: State): PricingTx {
    return {
      lockUser: async (userId) => this.lockUser(userId),
      findLatest: async () => {
        const latest = [...state.pricing].sort((a, b) => b.version - a.version)[0];
        return latest ? { ...latest } : null;
      },
      insert: async (values) => {
        if (state.pricing.some((v) => v.version === values.version)) throw uniqueViolation();
        const row: PricingVersion = { id: `price${this.nextId++}`, ...values, createdAt: this.clock() };
        state.pricing.push(row);
        return { ...row };
      },
      appendAudit: async (entry) => this.appendAudit(state, entry),
    };
  }

  // -------------------------------------------------------------------------
  // Qualification
  // -------------------------------------------------------------------------

  private qualificationStore(): QualificationStore {
    return {
      transaction: (fn) => this.run((state) => fn(this.qualificationTx(state))),
      findQualifications: async (hostIds) => {
        const result = new Map<string, StoredQualification>();
        for (const id of hostIds) {
          const row = this.state.qualifications.get(id);
          if (row) result.set(id, { ...row });
        }
        return result;
      },
      listEntries: async (hostId, limit) => {
        const q = this.state.qualifications.get(hostId);
        if (!q) return [];
        return this.state.entries
          .filter((e) => e.qualificationId === q.id)
          .sort((a, b) => b.verifiedAt.getTime() - a.verifiedAt.getTime() || b.id.localeCompare(a.id))
          .slice(0, limit)
          .map((e) => ({ ...e, flags: [...e.flags] }));
      },
      summarize: async (hostId) => {
        const q = this.state.qualifications.get(hostId);
        const entries = q ? this.state.entries.filter((e) => e.qualificationId === q.id) : [];
        const counted = entries.filter((e) => e.eligibleSeconds > 0);
        const perCustomer = new Map<string, number>();
        for (const e of entries) perCustomer.set(e.customerId, (perCustomer.get(e.customerId) ?? 0) + e.eligibleSeconds);
        return {
          settledCalls: entries.length,
          countedCalls: counted.length,
          distinctCustomers: new Set(counted.map((e) => e.customerId)).size,
          flaggedCalls: entries.filter((e) => e.flags.length > 0).length,
          topCustomerSeconds: Math.max(0, ...perCustomer.values()),
        };
      },
    };
  }

  private qualificationTx(state: State): QualificationTx {
    return {
      findCall: async (callId) => {
        const call = state.calls.get(callId);
        if (!call) return null;
        const profile = this.hosts.profiles().find((p) => p.id === call.hostId);
        if (!profile) return null;
        return { ...call, hostUserId: profile.userId };
      },
      eventExists: async (eventKey) => state.events.some((e) => e.eventKey === eventKey),
      insertEvent: async (event) => {
        if (state.events.some((e) => e.eventKey === event.eventKey)) throw uniqueViolation();
        state.events.push({ ...event });
      },
      listConnectionEvents: async (callId) => state.events.filter((e) => e.callId === callId).map((e) => ({ ...e })),
      findEntryByCall: async (callId) => {
        const entry = state.entries.find((e) => e.callId === callId);
        return entry ? { ...entry, flags: [...entry.flags] } : null;
      },
      lockQualification: async (hostId, requiredSeconds) => {
        if (!state.qualifications.has(hostId)) {
          state.qualifications.set(hostId, {
            id: `qual${this.nextId++}`,
            hostId,
            requiredSeconds,
            completedSeconds: 0,
            status: 'NOT_STARTED',
            startedAt: null,
            completedAt: null,
          });
        }
        return { ...state.qualifications.get(hostId)! };
      },
      countCountedEntries: async (qualificationId, customerId, since) =>
        state.entries.filter((e) => e.qualificationId === qualificationId && e.customerId === customerId && e.verifiedAt >= since && e.eligibleSeconds > 0)
          .length,
      findUserCreatedAt: async (userId) => this.users.all().find((u) => u.id === userId)?.createdAt ?? null,
      insertEntry: async (values) => {
        if (state.entries.some((e) => e.callId === values.callId)) throw uniqueViolation();
        const entry: StoredQualificationEntry = { id: `entry${this.nextId++}`, ...values, flags: [...values.flags], createdAt: this.clock() };
        state.entries.push(entry);
        return { ...entry, flags: [...entry.flags] };
      },
      updateQualification: async (id, values) => {
        const row = [...state.qualifications.values()].find((q) => q.id === id);
        if (!row) throw new Error(`No qualification ${id}`);
        Object.assign(row, values);
        return { ...row };
      },
    };
  }

  // -------------------------------------------------------------------------
  // Monetization
  // -------------------------------------------------------------------------

  private monetizationStore(): MonetizationStore {
    return {
      transaction: (fn) => this.run((state) => fn(this.monetizationTx(state))),
      find: async (hostId) => {
        const row = this.state.monetization.get(hostId);
        return row ? { ...row } : null;
      },
      list: async (filter) => {
        const rows = [...this.state.monetization.values()]
          .filter((m) => filter.statuses.includes(m.status))
          .sort((a, b) => (a.requestedAt?.getTime() ?? Infinity) - (b.requestedAt?.getTime() ?? Infinity) || a.id.localeCompare(b.id));
        return { rows: rows.slice(filter.offset, filter.offset + filter.limit).map((r) => ({ ...r })), total: rows.length };
      },
      listHistory: async (hostId) =>
        this.state.audit
          .filter((a) => a.entityType === 'HostMonetization' && a.entityId === hostId)
          .map((a, i) => ({ id: `audit${i}`, action: a.action, actorId: a.actorId, oldValues: a.oldValues ?? null, newValues: a.newValues ?? null, createdAt: a.createdAt })),
    };
  }

  private monetizationTx(state: State): MonetizationTx {
    return {
      lockUser: async (userId) => this.lockUser(userId),
      lockHostFacts: async (hostId) => this.factsFrom(state, hostId) ?? null,
      lockQualification: async (hostId) => {
        const row = state.qualifications.get(hostId);
        return row ? { ...row } : null;
      },
      lockMonetization: async (hostId) => {
        const row = state.monetization.get(hostId);
        return row ? { ...row } : null;
      },
      insertMonetization: async (hostId, values) => {
        if (state.monetization.has(hostId)) throw uniqueViolation();
        const at = this.clock();
        const row: StoredMonetization = { id: `mon${this.nextId++}`, hostId, ...values, createdAt: at, updatedAt: at };
        state.monetization.set(hostId, row);
        return { ...row };
      },
      updateMonetization: async (id, values) => {
        const row = [...state.monetization.values()].find((m) => m.id === id);
        if (!row) throw new Error(`No monetization ${id}`);
        Object.assign(row, values, { updatedAt: this.clock() });
        return { ...row };
      },
      appendAudit: async (entry) => this.appendAudit(state, entry),
    };
  }
}

