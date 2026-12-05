import { and } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { Queryable } from '@/server/discovery/discovery-store';
import type { Page } from '@/server/finance/finance-store';
import { ZERO } from '@/server/finance/finance-types';

/**
 * Read-only queries over host earnings. Nothing here writes: `HostEarning` rows are written once per
 * paid call at settlement (`call-engine.ts`), and the double-entry ledger (`LedgerEntry`) is the
 * source of truth they are reconciled against.
 */

export const EARNING_STATUSES = ['PENDING', 'AVAILABLE', 'PROCESSING', 'PAID', 'REVERSED'] as const;
export type EarningStatus = (typeof EARNING_STATUSES)[number];

export type EarningTotals = { calls: number; grossPaise: bigint; commissionPaise: bigint; netPaise: bigint };
export const NO_EARNINGS: EarningTotals = { calls: 0, grossPaise: ZERO, commissionPaise: ZERO, netPaise: ZERO };

/** Earnings created (settled) in `[from, to)`. Either bound may be left open. */
export type EarningRange = { from?: Date; to?: Date };

export type EarningRow = {
  id: string;
  hostId: string;
  callId: string;
  grossAmountPaise: bigint;
  commissionPaise: bigint;
  netAmountPaise: bigint;
  status: EarningStatus;
  availableAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
};

export type HostEarningTotals = EarningTotals & { hostId: string; hostName: string | null };

export type LedgerBalance = { debitPaise: bigint; creditPaise: bigint };

export type EarningsIssueKind =
  /** A settled paid call has charges but no earning. */
  | 'EARNING_MISSING'
  /** An earning exists for a call that was not billed as PAID. */
  | 'EARNING_ON_FREE_CALL'
  /** The earning belongs to a different host than the call. */
  | 'EARNING_HOST_MISMATCH'
  /** Earning gross/net differ from the sum of the call's per-minute charges. */
  | 'EARNING_CHARGES_MISMATCH'
  /** commission ≠ gross − net, or a negative amount. */
  | 'EARNING_SPLIT_INVALID'
  /** The totals stored on the call differ from its earning. */
  | 'EARNING_CALL_MISMATCH'
  /** The host share posted to the ledger for the call differs from its charges. */
  | 'LEDGER_MISMATCH';

export type EarningsIssue = { kind: EarningsIssueKind; callId: string; hostId: string; detail: string };

/** One paid or earning-bearing call with everything reconciliation compares. */
export type EarningAuditRow = {
  callId: string;
  hostId: string;
  billingMode: string;
  settled: boolean;
  callGrossPaise: bigint;
  callHostPaise: bigint;
  earning: { hostId: string; grossPaise: bigint; commissionPaise: bigint; netPaise: bigint } | null;
  charges: { count: number; grossPaise: bigint; hostPaise: bigint };
  /** Net credit to LIABILITY:HOST_EARNINGS_PAYABLE from the call's journals. */
  ledgerHostPaise: bigint;
};

export interface EarningsStore {
  /** Totals per status, for one host or all hosts. */
  totalsByStatus(filter: { hostId?: string } & EarningRange): Promise<Map<EarningStatus, EarningTotals>>;
  /** Totals per host (statuses other than REVERSED), largest net first. */
  listHostTotals(filter: EarningRange & Page): Promise<{ rows: HostEarningTotals[]; total: number }>;
  /** One host's earnings, newest first. */
  listEarnings(filter: { hostId: string } & Page): Promise<{ rows: EarningRow[]; total: number }>;
  /** Host share already charged on calls that have no earning yet (running or awaiting settlement). */
  unsettledHostCharges(): Promise<bigint>;
  /** Debit and credit totals of ledger accounts, by account code (missing accounts are absent). */
  accountBalances(codes: readonly string[]): Promise<Map<string, LedgerBalance>>;
  /** Calls whose earning, charges, call totals or ledger postings disagree (at most `limit`). */
  findAuditMismatches(limit: number): Promise<EarningAuditRow[]>;
}

/** Turns an audit row into the issues it shows (empty when everything agrees). */
export function issuesOf(row: EarningAuditRow): EarningsIssue[] {
  const issues: EarningsIssue[] = [];
  const add = (kind: EarningsIssueKind, detail: string) => issues.push({ kind, callId: row.callId, hostId: row.hostId, detail });
  const { earning, charges } = row;
  if (earning === null) {
    if (row.settled && charges.count > 0) add('EARNING_MISSING', `${charges.count} charges, host share ${charges.hostPaise} paise, no earning`);
  } else {
    if (row.billingMode !== 'PAID') add('EARNING_ON_FREE_CALL', `billing mode ${row.billingMode}`);
    if (earning.hostId !== row.hostId) add('EARNING_HOST_MISMATCH', `call host ${row.hostId}, earning host ${earning.hostId}`);
    if (earning.grossPaise !== charges.grossPaise || earning.netPaise !== charges.hostPaise) {
      add('EARNING_CHARGES_MISMATCH', `earning gross/net ${earning.grossPaise}/${earning.netPaise}, charges ${charges.grossPaise}/${charges.hostPaise}`);
    }
    if (earning.commissionPaise !== earning.grossPaise - earning.netPaise || earning.netPaise < ZERO || earning.commissionPaise < ZERO) {
      add('EARNING_SPLIT_INVALID', `gross ${earning.grossPaise}, commission ${earning.commissionPaise}, net ${earning.netPaise}`);
    }
    if (row.callGrossPaise !== earning.grossPaise || row.callHostPaise !== earning.netPaise) {
      add('EARNING_CALL_MISMATCH', `call gross/host ${row.callGrossPaise}/${row.callHostPaise}, earning ${earning.grossPaise}/${earning.netPaise}`);
    }
  }
  if (row.ledgerHostPaise !== charges.hostPaise) add('LEDGER_MISMATCH', `ledger host share ${row.ledgerHostPaise}, charges ${charges.hostPaise}`);
  return issues;
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

const EARNING = ['id', 'hostId', 'callId', 'grossAmountPaise', 'commissionPaise', 'netAmountPaise', 'status', 'availableAt', 'paidAt', 'createdAt'] as const;
const COUNTED: EarningStatus[] = ['PENDING', 'AVAILABLE', 'PROCESSING', 'PAID'];
const HOST_PAYABLE = 'LIABILITY:HOST_EARNINGS_PAYABLE';

const big = (value: unknown): bigint => (value === null || value === undefined ? ZERO : BigInt(String(value)));

/** Exported for database smoke checks; application code goes through `prismaEarningsStore`. */
export function prismaEarningsQueries(q: Queryable): EarningsStore {
  const { HostEarning, HostProfile, User, FinancialAccount, LedgerEntry } = q.orm.public;

  const inRange = (filter: { hostId?: string } & EarningRange) =>
    HostEarning.where((e) =>
      and(
        ...(filter.hostId !== undefined ? [e.hostId.eq(filter.hostId)] : []),
        ...(filter.from !== undefined ? [e.createdAt.gte(filter.from)] : []),
        ...(filter.to !== undefined ? [e.createdAt.lt(filter.to)] : []),
      ),
    );

  return {
    async totalsByStatus(filter) {
      const rows = await inRange(filter)
        .groupBy('status')
        .aggregate((a) => ({
          calls: a.count(),
          gross: a.sumBigInt('grossAmountPaise'),
          commission: a.sumBigInt('commissionPaise'),
          net: a.sumBigInt('netAmountPaise'),
        }));
      return new Map(rows.map((r) => [r.status as EarningStatus, { calls: r.calls, grossPaise: r.gross ?? ZERO, commissionPaise: r.commission ?? ZERO, netPaise: r.net ?? ZERO }]));
    },

    async listHostTotals(filter) {
      // Grouped per host and sorted here: the number of hosts with earnings is small (one row each).
      const grouped = await inRange(filter)
        .where((e) => e.status.in(COUNTED))
        .groupBy('hostId')
        .aggregate((a) => ({
          calls: a.count(),
          gross: a.sumBigInt('grossAmountPaise'),
          commission: a.sumBigInt('commissionPaise'),
          net: a.sumBigInt('netAmountPaise'),
        }));
      const sorted = grouped
        .map((r) => ({ hostId: r.hostId, calls: r.calls, grossPaise: r.gross ?? ZERO, commissionPaise: r.commission ?? ZERO, netPaise: r.net ?? ZERO }))
        .sort((a, b) => (b.netPaise === a.netPaise ? a.hostId.localeCompare(b.hostId) : b.netPaise > a.netPaise ? 1 : -1));
      const page = sorted.slice(filter.offset, filter.offset + filter.limit);
      const names = new Map<string, string | null>();
      if (page.length > 0) {
        const profiles = await HostProfile.select('id', 'userId')
          .where((h) => h.id.in(page.map((r) => r.hostId)))
          .all();
        const owners = await User.select('id', 'name', 'deletedAt')
          .where((u) => u.id.in(profiles.map((p) => p.userId)))
          .all();
        const ownerById = new Map(owners.map((o) => [o.id, o]));
        for (const p of profiles) {
          const owner = ownerById.get(p.userId);
          names.set(p.id, owner && owner.deletedAt === null ? owner.name : null);
        }
      }
      return { rows: page.map((r) => ({ ...r, hostName: names.get(r.hostId) ?? null })), total: sorted.length };
    },

    async listEarnings(filter) {
      const matching = () => HostEarning.where({ hostId: filter.hostId });
      const { total } = await matching().aggregate((a) => ({ total: a.count() }));
      const rows = await matching()
        .select(...EARNING)
        .orderBy([(e) => e.createdAt.desc(), (e) => e.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows: rows.map((r) => ({ ...r, status: r.status as EarningStatus })), total };
    },

    async unsettledHostCharges() {
      const plan = q.raw.sql`
        SELECT COALESCE(SUM(ch."hostAmountPaise"), 0)::int8 AS "total"
        FROM "CallCharge" ch
        WHERE NOT EXISTS (SELECT 1 FROM "HostEarning" e WHERE e."callId" = ch."callId")`
        .returnsRow({ total: 'pg/int8@1' })
        .build();
      const [row] = await q.query(plan);
      return big(row?.total);
    },

    async accountBalances(codes) {
      const result = new Map<string, LedgerBalance>();
      if (codes.length === 0) return result;
      const accounts = await FinancialAccount.select('id', 'accountCode')
        .where((a) => a.accountCode.in([...codes]))
        .all();
      for (const account of accounts) {
        const sums = await LedgerEntry.where({ accountId: account.id }).aggregate((a) => ({ debit: a.sumBigInt('debitPaise'), credit: a.sumBigInt('creditPaise') }));
        result.set(account.accountCode, { debitPaise: sums.debit ?? ZERO, creditPaise: sums.credit ?? ZERO });
      }
      return result;
    },

    async findAuditMismatches(limit) {
      const plan = q.raw.sql`
        WITH charges AS (
          SELECT "callId", COUNT(*)::int8 AS "count", SUM("grossAmountPaise")::int8 AS "gross", SUM("hostAmountPaise")::int8 AS "host"
          FROM "CallCharge" GROUP BY "callId"
        ), ledger AS (
          SELECT j."sourceId" AS "callId", SUM(le."creditPaise" - le."debitPaise")::int8 AS "host"
          FROM "JournalTransaction" j
          JOIN "LedgerEntry" le ON le."journalId" = j."id"
          JOIN "FinancialAccount" a ON a."id" = le."accountId"
          WHERE j."sourceType" = 'CallSession' AND a."accountCode" = ${HOST_PAYABLE}
          GROUP BY j."sourceId"
        ), audited AS (
          SELECT c."id" AS "callId", c."hostId" AS "hostId", c."billingMode"::text AS "billingMode", (c."settledAt" IS NOT NULL) AS "settled",
            c."grossAmountPaise" AS "callGross", c."hostEarningsPaise" AS "callHost", c."requestedAt" AS "requestedAt",
            e."id" AS "earningId", e."hostId" AS "earningHostId", e."grossAmountPaise" AS "earningGross",
            e."commissionPaise" AS "earningCommission", e."netAmountPaise" AS "earningNet",
            COALESCE(ch."count", 0)::int8 AS "chargeCount", COALESCE(ch."gross", 0)::int8 AS "chargesGross", COALESCE(ch."host", 0)::int8 AS "chargesHost",
            COALESCE(l."host", 0)::int8 AS "ledgerHost"
          FROM "CallSession" c
          LEFT JOIN "HostEarning" e ON e."callId" = c."id"
          LEFT JOIN charges ch ON ch."callId" = c."id"
          LEFT JOIN ledger l ON l."callId" = c."id"
          WHERE e."id" IS NOT NULL OR ch."callId" IS NOT NULL OR l."callId" IS NOT NULL
        )
        SELECT * FROM audited
        WHERE ("earningId" IS NULL AND "settled" AND "chargeCount" > 0)
          OR ("earningId" IS NOT NULL AND (
            "billingMode" <> 'PAID' OR "earningHostId" <> "hostId"
            OR "earningGross" <> "chargesGross" OR "earningNet" <> "chargesHost"
            OR "earningCommission" <> "earningGross" - "earningNet" OR "earningNet" < 0 OR "earningCommission" < 0
            OR "callGross" <> "earningGross" OR "callHost" <> "earningNet"))
          OR "ledgerHost" <> "chargesHost"
        ORDER BY "requestedAt" DESC
        LIMIT ${limit}`
        .returnsRow({
          callId: 'pg/text@1',
          hostId: 'pg/text@1',
          billingMode: 'pg/text@1',
          settled: 'pg/bool@1',
          callGross: 'pg/int8@1',
          callHost: 'pg/int8@1',
          requestedAt: 'pg/timestamptz-date@1',
          earningId: 'pg/text@1',
          earningHostId: 'pg/text@1',
          earningGross: 'pg/int8@1',
          earningCommission: 'pg/int8@1',
          earningNet: 'pg/int8@1',
          chargeCount: 'pg/int8@1',
          chargesGross: 'pg/int8@1',
          chargesHost: 'pg/int8@1',
          ledgerHost: 'pg/int8@1',
        })
        .build();
      const rows = await q.query(plan);
      return rows.map((r) => ({
        callId: r.callId,
        hostId: r.hostId,
        billingMode: r.billingMode,
        settled: Boolean(r.settled),
        callGrossPaise: big(r.callGross),
        callHostPaise: big(r.callHost),
        earning:
          r.earningId === null
            ? null
            : { hostId: String(r.earningHostId), grossPaise: big(r.earningGross), commissionPaise: big(r.earningCommission), netPaise: big(r.earningNet) },
        charges: { count: Number(big(r.chargeCount)), grossPaise: big(r.chargesGross), hostPaise: big(r.chargesHost) },
        ledgerHostPaise: big(r.ledgerHost),
      }));
    },
  };
}

export const prismaEarningsStore: EarningsStore = prismaEarningsQueries(db);
