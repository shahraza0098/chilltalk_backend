import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminEarningsHandlers } from '@/server/earnings-routes';
import { AdminOnly } from '../../_components/admin-only';
import { KeyValueList, StatTile } from '../../_components/ui/data-display';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { FilterTabs } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { Callout } from '../../_components/ui/review';
import { DetailSkeleton, ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { Badge } from '../../_components/ui/status-badge';
import { earningsRange, RANGE_FILTERS, type EarningsRange } from '../../_lib/earnings-labels';
import type { AdminEarningsOverview, AdminHostEarningTotals, AdminHostEarningTotalsRow } from '../../_lib/finance-types';
import { formatCount, formatPaise } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { pickParams, type SearchParamsRecord } from '../../_lib/query';

export const metadata: Metadata = { title: 'Earnings' };

const BASE_PATH = '/admin/earnings';
const QUERY_KEYS = ['range', 'from', 'to', 'page'] as const;
const STATUS_ROWS = [
  { key: 'pending', label: 'Pending' },
  { key: 'available', label: 'Available' },
  { key: 'processing', label: 'Processing' },
  { key: 'paid', label: 'Paid out' },
  { key: 'reversed', label: 'Reversed (not counted)' },
] as const;

export default function EarningsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <DetailSkeleton />
        </>
      }
    >
      <PageHeader
        title="Earnings"
        description="What hosts earned from paid calls and the platform's share, from settlement records and the ledger. Read-only. Coin purchases are not revenue here: they are customers' prepaid balances until coins are spent on calls."
        actions={
          <Link href="/admin/earnings/reconciliation" className="inline-flex items-center rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-800 shadow-xs hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800">
            Earnings reconciliation
          </Link>
        }
      />
      <Suspense fallback={<DetailSkeleton />}>
        <EarningsContent searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function EarningsContent({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const range = earningsRange({ range: query.range, fromDay: query.from, toDay: query.to });
  const rangeQuery = { from: range.from, to: range.to };

  return (
    <div className="space-y-6">
      <Panel>
        <div className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-end lg:justify-between">
          <FilterTabs basePath={BASE_PATH} query={query.range ? { range: query.range } : {}} param="range" options={RANGE_FILTERS} label="Period" />
          <Form action={BASE_PATH} className="flex flex-wrap items-end gap-2" aria-label="Custom period">
            <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              From (IST)
              <input type="date" name="from" defaultValue={query.from ?? ''} className={INPUT} />
            </label>
            <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              To (IST)
              <input type="date" name="to" defaultValue={query.to ?? ''} className={INPUT} />
            </label>
            <button type="submit" className="rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-500">
              Apply
            </button>
          </Form>
        </div>
        <p className="border-t border-zinc-100 px-5 py-2.5 text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          Showing: <span className="font-medium text-zinc-900 dark:text-zinc-100">{range.label}</span> · by settlement time
        </p>
      </Panel>

      {range.invalid ? (
        <ErrorState error={{ status: 422, code: 'VALIDATION_FAILED', message: range.invalid }} />
      ) : (
        <>
          <Suspense fallback={<DetailSkeleton />}>
            <Overview range={range} rangeQuery={rangeQuery} />
          </Suspense>
          <Suspense fallback={<ListPanelSkeleton />}>
            <HostList rangeQuery={rangeQuery} query={query} />
          </Suspense>
        </>
      )}
    </div>
  );
}

async function Overview({ range, rangeQuery }: { range: EarningsRange; rangeQuery: { from?: string; to?: string } }) {
  const result = await invokeAdminRead<AdminEarningsOverview>(adminEarningsHandlers.overview, { path: '/api/admin/earnings', query: rangeQuery });
  if (!result.ok) return <ErrorState error={result.error} retryHref={BASE_PATH} />;
  const { earned, byStatus, accounts, reconciliation } = result.data;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Customer charges on paid calls" value={formatPaise(earned.grossPaise)} hint="INR value of the coins spent on settled paid calls" />
        <StatTile label="Host earnings" value={formatPaise(earned.netPaise)} hint="Hosts' share of those charges" />
        <StatTile label="Platform share" value={formatPaise(earned.commissionPaise)} hint="Charges minus host earnings (nominal commission)" />
        <StatTile label="Paid calls settled" value={formatCount(earned.calls)} hint={range.label} />
      </div>

      <Callout tone="warning" title="Host payouts are not available yet">
        There is no payout or withdrawal backend. Earnings stay pending; nothing can be marked as paid out, and no payout has been made (paid out:{' '}
        {formatPaise(byStatus.paid?.netPaise ?? 0)}).
      </Callout>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel title="Earnings by status" description={`${range.label}. Pending, available and processing are still owed to hosts.`}>
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-100 text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-800">
                <th className="px-5 py-2 font-medium">Status</th>
                <th className="px-3 py-2 text-right font-medium">Calls</th>
                <th className="px-3 py-2 text-right font-medium">Charges</th>
                <th className="px-5 py-2 text-right font-medium">Host earnings</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {STATUS_ROWS.map((row) => {
                const t = byStatus[row.key];
                return (
                  <tr key={row.key}>
                    <td className="px-5 py-2 text-zinc-700 dark:text-zinc-300">{row.label}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCount(t?.calls ?? 0)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatPaise(t?.grossPaise ?? 0)}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{formatPaise(t?.netPaise ?? 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>

        <Panel
          title="Ledger position (all time)"
          description="Balances of the accounts call billing posts to. Not filtered by the period above."
          actions={reconciliation.differencePaise === 0 ? <Badge tone="success">Ledger agrees</Badge> : <Badge tone="danger">Ledger differs</Badge>}
        >
          <KeyValueList
            items={[
              { label: 'Owed to hosts (ledger)', value: `${formatPaise(reconciliation.hostEarningsPayablePaise)} · host earnings payable` },
              { label: 'Owed to hosts (earnings)', value: `${formatPaise(reconciliation.outstandingEarningsPaise)} outstanding earnings, plus ${formatPaise(reconciliation.unsettledHostChargesPaise)} host share on calls not yet settled` },
              { label: 'Difference', value: <span className={reconciliation.differencePaise === 0 ? '' : 'font-semibold text-red-700 dark:text-red-300'}>{formatPaise(reconciliation.differencePaise)}</span> },
              { label: 'Commission revenue', value: `${formatPaise(accounts.callCommissionRevenue.creditPaise)} credited · ${formatPaise(accounts.callCommissionRevenue.debitPaise)} debited` },
              { label: 'Bonus-coin subsidy', value: `${formatPaise(accounts.bonusCoinSubsidy.debitPaise)} expensed` },
            ]}
          />
          <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            The platform share is priced at the pricing&apos;s coin value; ledger commission revenue is what customers actually paid for the coins they spent, minus
            the host share. The two differ when coins were bought at a different price per coin than that value, or when bonus coins (bought with no money) were
            spent; when that leaves less than the host share, the shortfall is expensed as bonus-coin subsidy. That gap is expected, not a discrepancy.
          </p>
        </Panel>
      </div>

      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        Not available from the backend yet: total customer coins spent and total connected duration of paid calls. Per-call duration and billing mode are on each
        host&apos;s page (recent calls).
      </p>
    </>
  );
}

async function HostList({ rangeQuery, query }: { rangeQuery: { from?: string; to?: string }; query: Record<string, string> }) {
  const result = await invokeAdminRead<AdminHostEarningTotals>(adminEarningsHandlers.hosts, {
    path: '/api/admin/earnings/hosts',
    query: { ...rangeQuery, page: query.page, pageSize: 20 },
  });
  const listQuery = Object.fromEntries(Object.entries(query).filter(([k]) => k !== 'page'));
  return (
    <Panel title="Hosts with earnings" description="Largest host earnings first, for the period above. Hosts with no earnings in the period are not listed.">
      {result.ok ? (
        <>
          <DataTable
            caption="Host earnings"
            columns={HOST_COLUMNS}
            rows={result.data.items}
            rowKey={(r) => r.hostId}
            empty={{ title: 'No host earnings in this period' }}
          />
          <Pagination basePath={BASE_PATH} query={listQuery} {...result.data} />
        </>
      ) : (
        <div className="p-5">
          <ErrorState error={result.error} retryHref={BASE_PATH} />
        </div>
      )}
    </Panel>
  );
}

const INPUT =
  'mt-1 block rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-sm font-normal text-zinc-900 shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100';

const HOST_COLUMNS: Column<AdminHostEarningTotalsRow>[] = [
  {
    key: 'host',
    header: 'Host',
    cell: (r) => (
      <div className="min-w-0">
        <Link href={`${BASE_PATH}/hosts/${r.hostId}`} prefetch={false} className="font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          <span data-sensitive>{r.hostName ?? 'Deleted account'}</span>
        </Link>
        <p className="font-mono text-xs text-zinc-400">{r.hostId}</p>
      </div>
    ),
  },
  { key: 'calls', header: 'Paid calls', align: 'right', cell: (r) => formatCount(r.calls) },
  { key: 'gross', header: 'Customer charges', align: 'right', hideBelow: 'sm', cell: (r) => formatPaise(r.grossPaise) },
  { key: 'commission', header: 'Platform share', align: 'right', hideBelow: 'md', cell: (r) => formatPaise(r.commissionPaise) },
  { key: 'net', header: 'Host earnings', align: 'right', cell: (r) => <span className="font-medium">{formatPaise(r.netPaise)}</span> },
];
