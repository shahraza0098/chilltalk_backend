import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import type { AdminAccessDeps } from '@/server/admin/admin-access';
import { BONUS_COIN_SUBSIDY, CALL_COMMISSION_REVENUE, HOST_EARNINGS_PAYABLE } from '@/server/calls/call-billing';
import { toSafeNumber, ZERO } from '@/server/finance/finance-types';
import { requireHostApplicant, type HostAccessDeps } from '@/server/hosts/host-access';
import { EARNING_STATUSES, issuesOf, NO_EARNINGS, type EarningRow, type EarningsStore, type EarningStatus, type EarningTotals, type LedgerBalance } from './earnings-store';

/**
 * Host earnings: what a host has earned and what the platform owes, read from the settlement records
 * (`HostEarning`, one per paid call) and checked against the ledger. Read-only: earnings are written
 * only by call settlement, and nothing here moves them between statuses (payouts are not built yet,
 * so every earning stays PENDING until that module exists).
 */

export type EarningsDeps = { earnings: EarningsStore; now?: () => Date };

const now = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();
const DAY_MS = 24 * 60 * 60 * 1000;
/** India Standard Time (UTC+05:30, no daylight saving): "today" for hosts starts at IST midnight. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function startOfIstDay(at: Date): Date {
  const local = at.getTime() + IST_OFFSET_MS;
  return new Date(local - (local % DAY_MS) - IST_OFFSET_MS);
}

/** Statuses that count as earned. REVERSED earnings are shown separately and never in totals. */
const EARNED: readonly EarningStatus[] = ['PENDING', 'AVAILABLE', 'PROCESSING', 'PAID'];
/** Earned but not paid out yet: what the platform still owes the host. */
const OUTSTANDING: readonly EarningStatus[] = ['PENDING', 'AVAILABLE', 'PROCESSING'];

function sum(byStatus: Map<EarningStatus, EarningTotals>, statuses: readonly EarningStatus[]): EarningTotals {
  return statuses.reduce<EarningTotals>((t, status) => {
    const s = byStatus.get(status) ?? NO_EARNINGS;
    return { calls: t.calls + s.calls, grossPaise: t.grossPaise + s.grossPaise, commissionPaise: t.commissionPaise + s.commissionPaise, netPaise: t.netPaise + s.netPaise };
  }, NO_EARNINGS);
}

const hostTotals = (t: EarningTotals) => ({ calls: t.calls, netPaise: toSafeNumber(t.netPaise) });
const fullTotals = (t: EarningTotals) => ({ calls: t.calls, grossPaise: toSafeNumber(t.grossPaise), commissionPaise: toSafeNumber(t.commissionPaise), netPaise: toSafeNumber(t.netPaise) });
const statusKey = (status: EarningStatus) => status.toLowerCase() as Lowercase<EarningStatus>;

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

/**
 * `GET /api/hosts/me/earnings`: the signed-in host's earnings in INR paise. Hosts see net amounts
 * only (what they earn), like the call views; gross and commission are admin-only.
 */
export async function getMyEarnings(deps: EarningsDeps & HostAccessDeps, clerkUserId: string) {
  const { profile } = await requireHostApplicant(deps, clerkUserId);
  const at = now(deps);
  const today = startOfIstDay(at);
  const hostId = profile.id;
  const [all, day, week, month] = await Promise.all([
    deps.earnings.totalsByStatus({ hostId }),
    deps.earnings.totalsByStatus({ hostId, from: today }),
    deps.earnings.totalsByStatus({ hostId, from: new Date(today.getTime() - 6 * DAY_MS) }),
    deps.earnings.totalsByStatus({ hostId, from: new Date(today.getTime() - 29 * DAY_MS) }),
  ]);
  return {
    currency: 'INR' as const,
    lifetime: hostTotals(sum(all, EARNED)),
    today: hostTotals(sum(day, EARNED)),
    last7Days: hostTotals(sum(week, EARNED)),
    last30Days: hostTotals(sum(month, EARNED)),
    byStatus: Object.fromEntries(EARNING_STATUSES.map((s) => [statusKey(s), toSafeNumber((all.get(s) ?? NO_EARNINGS).netPaise)])) as Record<Lowercase<EarningStatus>, number>,
    /** Payouts are not available yet; earned amounts stay PENDING until they are. */
    payoutsAvailable: false,
    asOf: at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

/** Admin reports. The handlers run `requireAdmin` before calling these. */
export type AdminEarningsDeps = EarningsDeps & AdminAccessDeps;

const isoDate = z.iso.datetime({ offset: true }).transform((s) => new Date(s));

export const earningsRangeSchema = z
  .strictObject({ from: isoDate.optional(), to: isoDate.optional() })
  .refine((r) => r.from === undefined || r.to === undefined || r.from < r.to, { message: '`from` must be before `to`.' });

export const hostTotalsQuerySchema = z.strictObject({
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const hostEarningsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const reconcileQuerySchema = z.strictObject({ limit: z.coerce.number().int().min(1).max(500).default(100) });

const balance = (b: LedgerBalance | undefined) => ({ debitPaise: toSafeNumber(b?.debitPaise ?? ZERO), creditPaise: toSafeNumber(b?.creditPaise ?? ZERO) });

/**
 * The ledger view of host earnings. Every billed minute credits HOST_EARNINGS_PAYABLE when it is
 * charged; the earning row appears at settlement. So, until payouts exist:
 *   payable balance = outstanding earnings + host share charged on not-yet-settled calls.
 * `differencePaise` is 0 when the two agree.
 */
async function ledgerPosition(deps: EarningsDeps) {
  const [balances, all, unsettled] = await Promise.all([
    deps.earnings.accountBalances([HOST_EARNINGS_PAYABLE.code, CALL_COMMISSION_REVENUE.code, BONUS_COIN_SUBSIDY.code]),
    deps.earnings.totalsByStatus({}),
    deps.earnings.unsettledHostCharges(),
  ]);
  const payable = balances.get(HOST_EARNINGS_PAYABLE.code);
  const payableBalance = (payable?.creditPaise ?? ZERO) - (payable?.debitPaise ?? ZERO);
  const outstanding = sum(all, OUTSTANDING).netPaise;
  return {
    accounts: {
      hostEarningsPayable: balance(payable),
      callCommissionRevenue: balance(balances.get(CALL_COMMISSION_REVENUE.code)),
      bonusCoinSubsidy: balance(balances.get(BONUS_COIN_SUBSIDY.code)),
    },
    reconciliation: {
      hostEarningsPayablePaise: toSafeNumber(payableBalance),
      outstandingEarningsPaise: toSafeNumber(outstanding),
      unsettledHostChargesPaise: toSafeNumber(unsettled),
      differencePaise: toSafeNumber(payableBalance - outstanding - unsettled),
    },
  };
}

/** `GET /api/admin/earnings`: platform totals by status for a period, and the all-time ledger position. */
export async function getEarningsOverview(deps: AdminEarningsDeps, range: z.output<typeof earningsRangeSchema>) {
  const [byStatus, ledger] = await Promise.all([deps.earnings.totalsByStatus(range), ledgerPosition(deps)]);
  return {
    currency: 'INR' as const,
    range: { from: range.from?.toISOString() ?? null, to: range.to?.toISOString() ?? null },
    earned: fullTotals(sum(byStatus, EARNED)),
    byStatus: Object.fromEntries(EARNING_STATUSES.map((s) => [statusKey(s), fullTotals(byStatus.get(s) ?? NO_EARNINGS)])),
    ...ledger,
  };
}

/** `GET /api/admin/earnings/hosts`: earned totals per host for a period, largest first. */
export async function listHostEarningTotals(deps: AdminEarningsDeps, query: z.output<typeof hostTotalsQuerySchema>) {
  if (query.from !== undefined && query.to !== undefined && query.from >= query.to) throw new ApiError(422, 'VALIDATION_FAILED', '`from` must be before `to`.');
  const { rows, total } = await deps.earnings.listHostTotals({ from: query.from, to: query.to, limit: query.pageSize, offset: (query.page - 1) * query.pageSize });
  return {
    items: rows.map((r) => ({ hostId: r.hostId, hostName: r.hostName, ...fullTotals(r) })),
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.ceil(total / query.pageSize),
  };
}

const ID = /^[a-z0-9]{1,64}$/;

const earningView = (e: EarningRow) => ({
  earningId: e.id,
  callId: e.callId,
  status: e.status,
  grossPaise: toSafeNumber(e.grossAmountPaise),
  commissionPaise: toSafeNumber(e.commissionPaise),
  netPaise: toSafeNumber(e.netAmountPaise),
  availableAt: e.availableAt?.toISOString() ?? null,
  paidAt: e.paidAt?.toISOString() ?? null,
  createdAt: e.createdAt.toISOString(),
});

/** `GET /api/admin/earnings/hosts/:hostId`: one host's totals by status and their earnings, newest first. */
export async function getHostEarningsForAdmin(deps: AdminEarningsDeps, hostId: string, query: z.output<typeof hostEarningsQuerySchema>) {
  if (!ID.test(hostId)) throw new ApiError(404, 'HOST_NOT_FOUND', 'Host not found.');
  const [byStatus, page] = await Promise.all([
    deps.earnings.totalsByStatus({ hostId }),
    deps.earnings.listEarnings({ hostId, limit: query.pageSize, offset: (query.page - 1) * query.pageSize }),
  ]);
  return {
    hostId,
    currency: 'INR' as const,
    earned: fullTotals(sum(byStatus, EARNED)),
    byStatus: Object.fromEntries(EARNING_STATUSES.map((s) => [statusKey(s), fullTotals(byStatus.get(s) ?? NO_EARNINGS)])),
    items: page.rows.map(earningView),
    page: query.page,
    pageSize: query.pageSize,
    total: page.total,
    totalPages: Math.ceil(page.total / query.pageSize),
  };
}

/**
 * `GET /api/admin/earnings/reconcile`: per-call checks (earning vs charges vs call totals vs ledger
 * postings) and the all-time ledger position. Reports only; nothing is corrected automatically.
 */
export async function reconcileEarnings(deps: AdminEarningsDeps, query: z.output<typeof reconcileQuerySchema>) {
  const [rows, ledger] = await Promise.all([deps.earnings.findAuditMismatches(query.limit), ledgerPosition(deps)]);
  const issues = rows.flatMap(issuesOf);
  return {
    ok: issues.length === 0 && ledger.reconciliation.differencePaise === 0,
    issues,
    /** True when `limit` calls with issues were found; there may be more. */
    truncated: rows.length >= query.limit,
    ...ledger,
    checkedAt: now(deps).toISOString(),
  };
}
