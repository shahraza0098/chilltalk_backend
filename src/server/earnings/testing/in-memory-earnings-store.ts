import type { InMemoryCallStore } from '@/server/calls/testing/in-memory-call-store';
import type { Page } from '@/server/finance/finance-store';
import { ZERO } from '@/server/finance/finance-types';
import type { InMemoryFinanceStore } from '@/server/finance/testing/in-memory-finance-store';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { InMemoryHostStore } from '@/server/hosts/testing/in-memory-host-store';
import {
  NO_EARNINGS,
  type EarningAuditRow,
  type EarningRange,
  type EarningRow,
  type EarningsStore,
  type EarningStatus,
  type EarningTotals,
  type HostEarningTotals,
  type LedgerBalance,
  issuesOf,
} from '../earnings-store';

const HOST_PAYABLE = 'LIABILITY:HOST_EARNINGS_PAYABLE';
const COUNTED: EarningStatus[] = ['PENDING', 'AVAILABLE', 'PROCESSING', 'PAID'];

/**
 * Test double for `EarningsStore`, reading the in-memory call and finance stores the call engine
 * writes. An earning's `createdAt` is its call's settlement time. Tests can move an earning to another
 * status (`setStatus`) or corrupt a row (`patchEarning`) to exercise reports and reconciliation.
 */
export class InMemoryEarningsStore implements EarningsStore {
  private readonly statuses = new Map<string, EarningStatus>();
  private readonly patches = new Map<string, Partial<Pick<EarningRow, 'grossAmountPaise' | 'commissionPaise' | 'netAmountPaise' | 'hostId'>>>();

  constructor(
    private readonly calls: InMemoryCallStore,
    private readonly finance: InMemoryFinanceStore,
    private readonly hostOwners: (hostId: string) => { name: string; deletedAt: Date | null } | undefined,
  ) {}

  static over(world: { calls: InMemoryCallStore; finance: InMemoryFinanceStore; users: InMemoryUserStore; hosts: InMemoryHostStore }) {
    return new InMemoryEarningsStore(world.calls, world.finance, (hostId) => {
      const userId = world.hosts.profiles().find((p) => p.id === hostId)?.userId;
      return world.users.all().find((u) => u.id === userId);
    });
  }

  setStatus(callId: string, status: EarningStatus): void {
    this.statuses.set(callId, status);
  }
  patchEarning(callId: string, values: Partial<Pick<EarningRow, 'grossAmountPaise' | 'commissionPaise' | 'netAmountPaise' | 'hostId'>>): void {
    this.patches.set(callId, { ...this.patches.get(callId), ...values });
  }

  private rows(): EarningRow[] {
    const callById = new Map(this.calls.calls().map((c) => [c.id, c]));
    return this.calls.earnings().map((e, i) => {
      const call = callById.get(e.callId)!;
      return {
        id: `earning_${i + 1}`,
        ...e,
        ...this.patches.get(e.callId),
        status: this.statuses.get(e.callId) ?? 'PENDING',
        availableAt: null,
        paidAt: null,
        createdAt: call.settledAt ?? call.endedAt ?? call.requestedAt,
      };
    });
  }

  private matching(filter: { hostId?: string } & EarningRange): EarningRow[] {
    return this.rows().filter(
      (e) =>
        (filter.hostId === undefined || e.hostId === filter.hostId) &&
        (filter.from === undefined || e.createdAt >= filter.from) &&
        (filter.to === undefined || e.createdAt < filter.to),
    );
  }

  async totalsByStatus(filter: { hostId?: string } & EarningRange) {
    const totals = new Map<EarningStatus, EarningTotals>();
    for (const e of this.matching(filter)) {
      const t = totals.get(e.status) ?? NO_EARNINGS;
      totals.set(e.status, { calls: t.calls + 1, grossPaise: t.grossPaise + e.grossAmountPaise, commissionPaise: t.commissionPaise + e.commissionPaise, netPaise: t.netPaise + e.netAmountPaise });
    }
    return totals;
  }

  async listHostTotals(filter: EarningRange & Page) {
    const byHost = new Map<string, HostEarningTotals>();
    for (const e of this.matching(filter).filter((r) => COUNTED.includes(r.status))) {
      const owner = this.hostOwners(e.hostId);
      const t = byHost.get(e.hostId) ?? { hostId: e.hostId, hostName: owner && owner.deletedAt === null ? owner.name : null, ...NO_EARNINGS };
      byHost.set(e.hostId, { ...t, calls: t.calls + 1, grossPaise: t.grossPaise + e.grossAmountPaise, commissionPaise: t.commissionPaise + e.commissionPaise, netPaise: t.netPaise + e.netAmountPaise });
    }
    const sorted = [...byHost.values()].sort((a, b) => (b.netPaise === a.netPaise ? a.hostId.localeCompare(b.hostId) : b.netPaise > a.netPaise ? 1 : -1));
    return { rows: sorted.slice(filter.offset, filter.offset + filter.limit), total: sorted.length };
  }

  async listEarnings(filter: { hostId: string } & Page) {
    const rows = this.matching({ hostId: filter.hostId }).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { rows: rows.slice(filter.offset, filter.offset + filter.limit), total: rows.length };
  }

  async unsettledHostCharges() {
    const earned = new Set(this.calls.earnings().map((e) => e.callId));
    return this.calls
      .charges()
      .filter((c) => !earned.has(c.callId))
      .reduce((s, c) => s + c.hostAmountPaise, ZERO);
  }

  async accountBalances(codes: readonly string[]) {
    const result = new Map<string, LedgerBalance>();
    for (const journal of this.finance.journals()) {
      for (const line of journal.lines) {
        if (!codes.includes(line.accountCode)) continue;
        const b = result.get(line.accountCode) ?? { debitPaise: ZERO, creditPaise: ZERO };
        result.set(line.accountCode, { debitPaise: b.debitPaise + line.debitPaise, creditPaise: b.creditPaise + line.creditPaise });
      }
    }
    return result;
  }

  async findAuditMismatches(limit: number) {
    const earnings = new Map(this.rows().map((e) => [e.callId, e]));
    const charges = this.calls.charges();
    const journals = this.finance.journals().filter((j) => j.sourceType === 'CallSession');
    const audited: EarningAuditRow[] = [];
    for (const call of this.calls.calls().sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime())) {
      const mine = charges.filter((c) => c.callId === call.id);
      const ledger = journals
        .filter((j) => j.sourceId === call.id)
        .flatMap((j) => j.lines)
        .filter((l) => l.accountCode === HOST_PAYABLE);
      const earning = earnings.get(call.id);
      if (earning === undefined && mine.length === 0 && ledger.length === 0) continue;
      const row: EarningAuditRow = {
        callId: call.id,
        hostId: call.hostId,
        billingMode: call.billingMode,
        settled: call.settledAt !== null,
        callGrossPaise: call.grossAmountPaise,
        callHostPaise: call.hostEarningsPaise,
        earning: earning ? { hostId: earning.hostId, grossPaise: earning.grossAmountPaise, commissionPaise: earning.commissionPaise, netPaise: earning.netAmountPaise } : null,
        charges: { count: mine.length, grossPaise: mine.reduce((s, c) => s + c.grossAmountPaise, ZERO), hostPaise: mine.reduce((s, c) => s + c.hostAmountPaise, ZERO) },
        ledgerHostPaise: ledger.reduce((s, l) => s + l.creditPaise - l.debitPaise, ZERO),
      };
      if (issuesOf(row).length > 0) audited.push(row);
      if (audited.length >= limit) break;
    }
    return audited;
  }
}
