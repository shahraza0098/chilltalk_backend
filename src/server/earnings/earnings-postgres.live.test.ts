import 'dotenv/config';
import { describe, expect, it } from 'vitest';
import { BONUS_COIN_SUBSIDY, CALL_COMMISSION_REVENUE, HOST_EARNINGS_PAYABLE } from '@/server/calls/call-billing';
import { ZERO } from '@/server/finance/finance-types';
import { EARNING_STATUSES, issuesOf, prismaEarningsStore as store } from './earnings-store';

/**
 * Read-only checks of the earnings queries on the real PostgreSQL dev database: every query runs,
 * and whatever earnings the database holds reconcile with their charges and the ledger. Nothing is
 * written. Run with `pnpm test:live`.
 */
describe('earnings queries on PostgreSQL (read-only)', () => {
  it('totals by status, per host and per earning agree with each other', async () => {
    const byStatus = await store.totalsByStatus({});
    for (const status of byStatus.keys()) expect(EARNING_STATUSES).toContain(status);
    for (const t of byStatus.values()) expect(t.commissionPaise).toBe(t.grossPaise - t.netPaise);

    const hosts = await store.listHostTotals({ limit: 1000, offset: 0 });
    const earnedNet = (['PENDING', 'AVAILABLE', 'PROCESSING', 'PAID'] as const).reduce((s, k) => s + (byStatus.get(k)?.netPaise ?? ZERO), ZERO);
    expect(hosts.rows.reduce((s, h) => s + h.netPaise, ZERO)).toBe(earnedNet);
    expect(hosts.total).toBe(hosts.rows.length);

    for (const host of hosts.rows.slice(0, 3)) {
      const page = await store.listEarnings({ hostId: host.hostId, limit: 500, offset: 0 });
      expect(page.rows.every((e) => e.hostId === host.hostId)).toBe(true);
      const mine = await store.totalsByStatus({ hostId: host.hostId });
      expect([...mine.values()].reduce((s, t) => s + t.calls, 0)).toBe(page.total);
    }

    const future = await store.totalsByStatus({ from: new Date(Date.now() + 86_400_000) });
    expect(future.size).toBe(0);
  });

  it('reconciles: no per-call mismatches, and the payable balance matches outstanding earnings', async () => {
    const mismatches = await store.findAuditMismatches(100);
    expect(mismatches.flatMap(issuesOf)).toEqual([]);

    const balances = await store.accountBalances([HOST_EARNINGS_PAYABLE.code, CALL_COMMISSION_REVENUE.code, BONUS_COIN_SUBSIDY.code]);
    const payable = balances.get(HOST_EARNINGS_PAYABLE.code) ?? { debitPaise: ZERO, creditPaise: ZERO };
    const byStatus = await store.totalsByStatus({});
    const outstanding = (['PENDING', 'AVAILABLE', 'PROCESSING'] as const).reduce((s, k) => s + (byStatus.get(k)?.netPaise ?? ZERO), ZERO);
    const unsettled = await store.unsettledHostCharges();
    expect(payable.creditPaise - payable.debitPaise - outstanding - unsettled).toBe(ZERO);
  });
});
