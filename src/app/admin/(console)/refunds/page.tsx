import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../_components/admin-only';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { StatusBadge } from '../../_components/ui/status-badge';
import type { AdminRefund, AdminRefundList } from '../../_lib/finance-types';
import { formatCount, formatDateTime, formatPaise, formatRelative, humanizeEnum } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { REFUND_STATUS_FILTERS } from '../../_lib/money-labels';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';
import { adminActorLabel } from '../../_lib/review-labels';

export const metadata: Metadata = { title: 'Refunds' };

const BASE_PATH = '/admin/refunds';
const QUERY_KEYS = ['status', 'page'] as const;

export default function RefundsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <ListPanelSkeleton />
        </>
      }
    >
      <PageHeader
        title="Refunds"
        description="Refunds requested by administrators, newest first. A refund is requested from its payment's page and succeeds only when the payment provider confirms it."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <RefundList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function RefundList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<AdminRefundList>(adminPaymentHandlers.listRefunds, { path: '/api/admin/payments/refunds', query });

  return (
    <Panel>
      <div className="border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="status" options={REFUND_STATUS_FILTERS} label="Refund status" />
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Refunds"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.refundId}
            empty={{
              title: query.status ? 'No refunds with this status' : 'No refunds yet',
              description: query.status ? <ClearFilters basePath={BASE_PATH} /> : 'Refunds are requested from a payment’s page.',
            }}
          />
          <Pagination basePath={BASE_PATH} query={query} {...result.data} />
        </>
      ) : (
        <div className="p-5">
          <ErrorState error={result.error} retryHref={hrefWith(BASE_PATH, query, {})} />
        </div>
      )}
    </Panel>
  );
}

const COLUMNS: Column<AdminRefund>[] = [
  {
    key: 'refund',
    header: 'Refund',
    cell: (row) => (
      <div>
        <p className="font-mono text-xs text-zinc-900 dark:text-zinc-100">{row.refundId}</p>
        <Link href={`/admin/payments/${row.paymentOrderId}#refunds`} prefetch={false} className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          Payment {row.paymentOrderId}
        </Link>
      </div>
    ),
  },
  { key: 'amount', header: 'Amount', align: 'right', cell: (row) => formatPaise(row.amountPaise) },
  {
    key: 'status',
    header: 'Status',
    cell: (row) => (
      <span>
        <StatusBadge status={row.status} />
        {row.failureReason ? <span className="mt-1 block text-xs text-zinc-500">{humanizeEnum(row.failureReason)}</span> : null}
      </span>
    ),
  },
  {
    key: 'coins',
    header: 'Coins taken back',
    align: 'right',
    hideBelow: 'sm',
    cell: (row) => `${formatCount(row.purchasedCoinsReversed)} paid${row.bonusCoinsReversed > 0 ? ` + ${formatCount(row.bonusCoinsReversed)} bonus` : ''}`,
  },
  { key: 'by', header: 'Requested by', hideBelow: 'md', cell: (row) => adminActorLabel(row.requestedBy) },
  { key: 'requested', header: 'Requested', hideBelow: 'md', cell: (row) => <time dateTime={row.createdAt} title={formatDateTime(row.createdAt)}>{formatRelative(row.createdAt)}</time> },
  { key: 'settled', header: 'Settled', hideBelow: 'lg', cell: (row) => formatDateTime(row.settledAt) },
];
