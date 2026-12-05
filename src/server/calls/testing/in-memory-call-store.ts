import type { InMemoryFinanceStore } from '@/server/finance/testing/in-memory-finance-store';
import { ZERO } from '@/server/finance/finance-types';
import type { InMemoryMarketplace } from '@/server/testing/in-memory-marketplace';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { OPEN_STATUSES } from '../call-rules';
import type { CallEventKind, CallRow, CallStore, CallTx, ChargeRow, EarningInsert, UserName } from '../call-store';

type State = {
  calls: Map<string, CallRow>;
  events: { callId: string; kind: CallEventKind; key: string; metadata: Record<string, unknown>; at: Date }[];
  charges: ChargeRow[];
  earnings: EarningInsert[];
};

const clone = (s: State): State => ({
  calls: new Map([...s.calls].map(([k, v]) => [k, { ...v }])),
  events: s.events.map((e) => ({ ...e })),
  charges: s.charges.map((c) => ({ ...c })),
  earnings: s.earnings.map((e) => ({ ...e })),
});

function uniqueViolation(what: string): Error {
  return Object.assign(new Error(`duplicate key value violates unique constraint (${what})`), { sqlState: '23505' });
}

/**
 * Test double for `CallStore`. Its transactions run inside the in-memory finance store's, so a call
 * update and its wallet/journal writes commit or roll back together. It mirrors the database's
 * one-open-call-per-host / per-customer unique indexes and keeps the qualification store's view of
 * calls in sync (participant events live in the marketplace double, as in PostgreSQL's CallEvent).
 */
export class InMemoryCallStore implements CallStore {
  private state: State = { calls: new Map(), events: [], charges: [], earnings: [] };
  private seq = 1;

  constructor(
    private readonly finance: InMemoryFinanceStore,
    private readonly market: InMemoryMarketplace,
    private readonly users?: InMemoryUserStore,
  ) {}

  calls(): CallRow[] {
    return [...this.state.calls.values()].map((c) => ({ ...c }));
  }
  callEvents() {
    return this.state.events.map((e) => ({ ...e }));
  }
  charges() {
    return this.state.charges.map((c) => ({ ...c }));
  }
  earnings() {
    return this.state.earnings.map((e) => ({ ...e }));
  }
  /** Test-only direct write (e.g. to simulate a crash between steps). */
  patch(id: string, values: Partial<CallRow>): void {
    Object.assign(this.state.calls.get(id)!, values);
    this.mirror(this.state.calls.get(id)!);
  }

  private mirror(call: CallRow): void {
    this.market.upsertCall({
      id: call.id,
      customerId: call.customerId,
      hostId: call.hostId,
      status: call.status,
      billingMode: call.billingMode,
      isTest: call.isTest,
      connectedAt: call.connectedAt,
      endedAt: call.endedAt,
    });
  }

  async transaction<T>(fn: (tx: CallTx) => Promise<T>): Promise<T> {
    let working!: State;
    const result = await this.finance.transaction(async (finance) => {
      working = clone(this.state);
      return fn(this.txOver(working, finance));
    });
    this.state = working;
    for (const call of working.calls.values()) this.mirror(call);
    return result;
  }

  private assertOneOpen(s: State, call: CallRow): void {
    if (!OPEN_STATUSES.includes(call.status)) return;
    for (const other of s.calls.values()) {
      if (other.id === call.id || !OPEN_STATUSES.includes(other.status)) continue;
      if (other.hostId === call.hostId) throw uniqueViolation('call_one_open_per_host');
      if (other.customerId === call.customerId) throw uniqueViolation('call_one_open_per_customer');
    }
  }

  private txOver(s: State, finance: Parameters<Parameters<InMemoryFinanceStore['transaction']>[0]>[0]): CallTx {
    return {
      finance,
      readBillingPreference: async (hostId) => ({
        acceptPaidCalls: this.market.settingsOf(hostId)?.acceptPaidCalls ?? true,
        monetizationStatus: this.market.monetizationOf(hostId)?.status ?? null,
      }),
      lockCall: async (id) => {
        const c = s.calls.get(id);
        return c ? { ...c } : null;
      },
      findCallByKey: async (key) => {
        const c = [...s.calls.values()].find((x) => x.idempotencyKey === key);
        return c ? { ...c } : null;
      },
      insertCall: async (values) => {
        if ([...s.calls.values()].some((c) => c.idempotencyKey === values.idempotencyKey)) throw uniqueViolation('CallSession_idempotencyKey_key');
        const call: CallRow = {
          id: `call${this.seq++}`,
          livekitRoomName: null,
          acceptedAt: null,
          connectedAt: null,
          endedAt: null,
          durationSeconds: 0,
          billedIntervals: 0,
          billingCutoffSeconds: null,
          totalChargedCoins: ZERO,
          paidCoinsCharged: ZERO,
          bonusCoinsCharged: ZERO,
          grossAmountPaise: ZERO,
          hostEarningsPaise: ZERO,
          platformRevenuePaise: ZERO,
          endReason: null,
          endedBy: null,
          settledAt: null,
          settlementError: null,
          createdAt: values.requestedAt,
          ...values,
        };
        this.assertOneOpen(s, call);
        s.calls.set(call.id, call);
        return { ...call };
      },
      updateCall: async (id, values) => {
        const next = { ...s.calls.get(id)!, ...values };
        if (next.billedIntervals > next.reservedIntervals || next.reservedIntervals < 0) throw Object.assign(new Error('check call_session_counters'), { sqlState: '23514' });
        this.assertOneOpen(s, next);
        s.calls.set(id, next);
        return { ...next };
      },
      appendEvent: async (callId, kind, key, metadata, at) => {
        if (s.events.some((e) => e.callId === callId && e.key === key)) return;
        s.events.push({ callId, kind, key, metadata, at });
      },
      listConnectionEvents: async (callId) =>
        this.market
          .events()
          .filter((e) => e.callId === callId)
          .map((e) => ({ eventKey: e.eventKey, role: e.role, type: e.type, occurredAt: e.occurredAt })),
      countRequestsSince: async (customerId, since) => [...s.calls.values()].filter((c) => c.customerId === customerId && c.requestedAt >= since).length,
      findOpenCall: async (filter) => {
        const c = [...s.calls.values()].find(
          (x) => OPEN_STATUSES.includes(x.status) && ('customerId' in filter ? x.customerId === filter.customerId : x.hostId === filter.hostId),
        );
        return c ? { ...c } : null;
      },
      listCharges: async (callId) => s.charges.filter((c) => c.callId === callId).sort((a, b) => a.intervalNumber - b.intervalNumber).map((c) => ({ ...c })),
      insertCharge: async (values) => {
        if (s.charges.some((c) => c.callId === values.callId && c.intervalNumber === values.intervalNumber)) throw uniqueViolation('CallCharge_callId_intervalNumber_key');
        s.charges.push({ ...values });
      },
      insertEarning: async (values) => {
        if (s.earnings.some((e) => e.callId === values.callId)) throw uniqueViolation('HostEarning_callId_key');
        s.earnings.push({ ...values });
      },
      hasEarning: async (callId) => s.earnings.some((e) => e.callId === callId),
    };
  }

  async findCall(id: string) {
    const c = this.state.calls.get(id);
    return c ? { ...c } : null;
  }
  async findOpenCallFor(userId: string, hostId: string | null) {
    const c = [...this.state.calls.values()].find((x) => OPEN_STATUSES.includes(x.status) && (x.customerId === userId || (hostId !== null && x.hostId === hostId)));
    return c ? { ...c } : null;
  }
  async listHistory(filter: ({ customerId: string } | { hostId: string }) & { limit: number; offset: number }) {
    const rows = [...this.state.calls.values()]
      .filter((c) => ('customerId' in filter ? c.customerId === filter.customerId : c.hostId === filter.hostId))
      .sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime())
      .map((c) => ({ ...c }));
    return { rows: rows.slice(filter.offset, filter.offset + filter.limit), total: rows.length };
  }
  async findUserNames(userIds: readonly string[]) {
    const names = new Map<string, UserName>();
    for (const user of this.users?.all() ?? []) if (userIds.includes(user.id)) names.set(user.id, { name: user.name, deletedAt: user.deletedAt });
    return names;
  }
  async listForSweep(limit: number) {
    return [...this.state.calls.values()]
      .filter((c) => OPEN_STATUSES.includes(c.status) || c.settledAt === null)
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }
}
