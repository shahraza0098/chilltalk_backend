import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { directoryHandlers } from '@/server/admin-directory/directory-routes';
import { adminEarningsHandlers } from '@/server/earnings-routes';
import { adminMonetizationHandlers } from '@/server/marketplace-routes';
import { AdminOnly } from '../../../../_components/admin-only';
import { StatTile } from '../../../../_components/ui/data-display';
import { DataTable, type Column } from '../../../../_components/ui/data-table';
import { PageHeader, Panel } from '../../../../_components/ui/page-header';
import { Pagination } from '../../../../_components/ui/pagination';
import { Callout } from '../../../../_components/ui/review';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../../_components/ui/states';
import { Badge, StatusBadge } from '../../../../_components/ui/status-badge';
import type { AdminUserCall, AdminUserDetail } from '../../../../_lib/directory-types';
import { earningsRange } from '../../../../_lib/earnings-labels';
import type { AdminEarningEntry, AdminHostEarningTotals, AdminHostEarnings } from '../../../../_lib/finance-types';
import type { MonetizationDetail } from '../../../../_lib/review-types';
import { formatCount, formatDateTime, formatDuration, formatPaise, formatRelative, humanizeEnum } from '../../../../_lib/format';
import { invokeAdminRead } from '../../../../_lib/invoke-admin-read';
import { pickParams, type SearchParamsRecord } from '../../../../_lib/query';

export const metadata: Metadata = { title: 'Host earnings' };

const BACK = { href: '/admin/earnings', label: 'Earnings' };
const STATUS_ROWS = [
  { key: 'pending', label: 'Pending' },
  { key: 'available', label: 'Available' },
  { key: 'processing', label: 'Processing' },
  { key: 'paid', label: 'Paid out' },
  { key: 'reversed', label: 'Reversed' },
] as const;

export default function HostEarningsPage({ params, searchParams }: { params: Promise<{ hostId: string }>; searchParams: Promise<SearchParamsRecord> }) {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <DetailSkeleton />
        </>
      }
    >
      <Suspense
        fallback={
          <>
            <PageHeader title="Host earnings" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <HostEarnings params={params} searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

/**
 * The host's earned total for one period, read from the per-host totals endpoint for that period
 * (the same server aggregation as the list). Pages through the (small) list of hosts with earnings.
 */
async function windowTotal(hostId: string, range: { from?: string }) {
  for (let page = 1; page <= 20; page++) {
    const result = await invokeAdminRead<AdminHostEarningTotals>(adminEarningsHandlers.hosts, { path: '/api/admin/earnings/hosts', query: { from: range.from, page, pageSize: 100 } });
    if (!result.ok) return { ok: false as const, error: result.error };
    const row = result.data.items.find((r) => r.hostId === hostId);
    if (row) return { ok: true as const, row };
    if (page >= result.data.totalPages) break;
  }
  return { ok: true as const, row: null };
}

async function HostEarnings({ params, searchParams }: { params: Promise<{ hostId: string }>; searchParams: Promise<SearchParamsRecord> }) {
  const { hostId } = await params;
  const query = pickParams(await searchParams, ['page']);
  const path = encodeURIComponent(hostId);

  // The host must exist (the earnings report alone answers zeros for any id).
  const host = await invokeAdminRead<MonetizationDetail>(adminMonetizationHandlers.getOne, { path: `/api/admin/monetization/${path}`, params: { hostId } });
  if (!host.ok) {
    const error = host.error.code === 'MONETIZATION_NOT_FOUND' ? { ...host.error, code: 'HOST_NOT_FOUND', message: 'Host not found.' } : host.error;
    return (
      <>
        <PageHeader title="Host earnings" back={BACK} />
        <ErrorState error={error} retryHref={`/admin/earnings/hosts/${path}`} />
      </>
    );
  }

  const [earnings, today, week, month, user] = await Promise.all([
    invokeAdminRead<AdminHostEarnings>(adminEarningsHandlers.host, { path: `/api/admin/earnings/hosts/${path}`, params: { hostId }, query: { page: query.page, pageSize: 25 } }),
    windowTotal(hostId, earningsRange({ range: 'today' })),
    windowTotal(hostId, earningsRange({ range: '7d' })),
    windowTotal(hostId, earningsRange({ range: '30d' })),
    invokeAdminRead<AdminUserDetail>(directoryHandlers.getUser, { path: `/api/admin/users/${encodeURIComponent(host.data.host.userId)}`, params: { userId: host.data.host.userId } }),
  ]);
  if (!earnings.ok) {
    return (
      <>
        <PageHeader title="Host earnings" back={BACK} />
        <ErrorState error={earnings.error} retryHref={`/admin/earnings/hosts/${path}`} />
      </>
    );
  }
  const { earned, byStatus } = earnings.data;
  const recentCalls = user.ok ? user.data.calls.recent.filter((c) => c.role === 'HOST') : [];
  const durationByCall = new Map(recentCalls.map((c) => [c.callId, c]));
  const windows = [
    { label: 'Today', w: today },
    { label: 'Last 7 days', w: week },
    { label: 'Last 30 days', w: month },
  ];

  return (
    <>
      <PageHeader
        back={BACK}
        title={<span data-sensitive>{host.data.host.displayName}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {host.data.monetization ? <StatusBadge status={host.data.monetization.status} /> : <Badge>Not monetized</Badge>}
            <span className="font-mono text-xs text-zinc-400">{hostId}</span>
            <Link href={`/admin/users/${encodeURIComponent(host.data.host.userId)}`} prefetch={false} className="text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
              User account
            </Link>
            <Link href={`/admin/monetization/${path}`} prefetch={false} className="text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
              Monetization
            </Link>
          </span>
        }
      />

      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {windows.map(({ label, w }) => (
            <StatTile
              key={label}
              label={label}
              value={w.ok ? formatPaise(w.row?.netPaise ?? 0) : '—'}
              hint={w.ok ? `${formatCount(w.row?.calls ?? 0)} paid calls · IST` : 'Could not load'}
            />
          ))}
          <StatTile label="All time" value={formatPaise(earned.netPaise)} hint={`${formatCount(earned.calls)} paid calls · charges ${formatPaise(earned.grossPaise)}`} />
        </div>

        <Callout tone="warning" title="Payouts are not available yet">
          This host&apos;s earnings stay pending until a payout module exists. Paid out so far: {formatPaise(byStatus.paid?.netPaise ?? 0)}.
        </Callout>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Panel title="By status (all time)" className="lg:col-span-1">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-100 text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-800">
                  <th className="px-5 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 text-right font-medium">Calls</th>
                  <th className="px-5 py-2 text-right font-medium">Earnings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {STATUS_ROWS.map((row) => (
                  <tr key={row.key}>
                    <td className="px-5 py-2 text-zinc-700 dark:text-zinc-300">{row.label}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCount(byStatus[row.key]?.calls ?? 0)}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{formatPaise(byStatus[row.key]?.netPaise ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500 dark:border-zinc-800">
              All time: charges {formatPaise(earned.grossPaise)}, platform share {formatPaise(earned.commissionPaise)}, host {formatPaise(earned.netPaise)}.
            </p>
          </Panel>

          <Panel title="Recent calls (all billing modes)" description="The latest calls this host received. Free calls earn nothing and are expected to have no earning." className="lg:col-span-2">
            {user.ok ? (
              <DataTable caption="Recent calls" columns={CALL_COLUMNS} rows={recentCalls} rowKey={(c) => c.callId} empty={{ title: 'No calls received' }} />
            ) : (
              <div className="p-4">
                <ErrorState error={user.error} compact />
              </div>
            )}
          </Panel>
        </div>

        <Panel title="Call earnings" description="One entry per settled paid call (earnings exist only for paid calls), newest first. Ledger reference: the call's journals (source CallSession).">
          <DataTable
            caption="Call earnings"
            columns={earningColumns(durationByCall)}
            rows={earnings.data.items}
            rowKey={(e) => e.earningId}
            empty={{ title: 'No earnings yet', description: 'This host has not had a settled paid call.' }}
          />
          <Pagination basePath={`/admin/earnings/hosts/${path}`} query={query} {...earnings.data} />
        </Panel>
      </div>
    </>
  );
}

function earningColumns(calls: Map<string, AdminUserCall>): Column<AdminEarningEntry>[] {
  return [
    {
      key: 'call',
      header: 'Call / ledger reference',
      cell: (e) => (
        <div>
          <p className="font-mono text-xs text-zinc-900 dark:text-zinc-100">{e.callId}</p>
          <p className="font-mono text-[11px] text-zinc-400">earning {e.earningId}</p>
        </div>
      ),
    },
    { key: 'settled', header: 'Settled', hideBelow: 'sm', cell: (e) => <time dateTime={e.createdAt} title={formatDateTime(e.createdAt)}>{formatDateTime(e.createdAt)}</time> },
    { key: 'mode', header: 'Billing', hideBelow: 'lg', cell: (e) => { const call = calls.get(e.callId); return call ? humanizeEnum(call.billingMode) : <span className="text-zinc-400">—</span>; } },
    {
      key: 'duration',
      header: 'Connected',
      align: 'right',
      hideBelow: 'md',
      cell: (e) => {
        const call = calls.get(e.callId);
        return call ? formatDuration(call.durationSeconds) : <span className="text-zinc-400" title="Only the latest calls carry a duration here">—</span>;
      },
    },
    { key: 'gross', header: 'Customer charge', align: 'right', cell: (e) => formatPaise(e.grossPaise) },
    { key: 'commission', header: 'Platform share', align: 'right', hideBelow: 'sm', cell: (e) => formatPaise(e.commissionPaise) },
    { key: 'net', header: 'Host earning', align: 'right', cell: (e) => <span className="font-medium">{formatPaise(e.netPaise)}</span> },
    { key: 'status', header: 'Status', cell: (e) => <StatusBadge status={e.status} /> },
  ];
}

const CALL_COLUMNS: Column<AdminUserCall>[] = [
  { key: 'when', header: 'When', className: 'whitespace-nowrap', cell: (c) => <time dateTime={c.requestedAt} title={formatDateTime(c.requestedAt)}>{formatRelative(c.requestedAt)}</time> },
  {
    key: 'billing',
    header: 'Billing mode',
    cell: (c) => <Badge tone={c.billingMode === 'PAID' ? 'info' : 'neutral'}>{c.billingMode === 'PAID' ? 'Paid' : humanizeEnum(c.billingMode)}</Badge>,
  },
  { key: 'status', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
  { key: 'duration', header: 'Connected', align: 'right', cell: (c) => formatDuration(c.durationSeconds) },
  { key: 'coins', header: 'Coins charged', align: 'right', hideBelow: 'sm', cell: (c) => formatCount(c.chargedCoins) },
  { key: 'call', header: 'Call', hideBelow: 'md', cell: (c) => <span className="font-mono text-xs">{c.callId}</span> },
];
