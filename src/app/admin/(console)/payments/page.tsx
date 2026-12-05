import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../_components/admin-only';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs, SearchForm } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { StatusBadge } from '../../_components/ui/status-badge';
import type { AdminOrder, AdminOrderList } from '../../_lib/finance-types';
import { formatCount, formatDateTime, formatPaise, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { PAYMENT_STATUS_FILTERS } from '../../_lib/money-labels';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';

export const metadata: Metadata = { title: 'Payments' };

const BASE_PATH = '/admin/payments';
const QUERY_KEYS = ['status', 'userId', 'page'] as const;

export default function PaymentsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Payments"
        description="Coin purchase orders, newest first. Amounts are in INR as charged; coins are what the order credits. Customers are shown by user ID only."
        actions={
          <Link href="/admin/payments/events" className="inline-flex items-center rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-800 shadow-xs hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800">
            Provider events
          </Link>
        }
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <PaymentList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function PaymentList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<AdminOrderList>(adminPaymentHandlers.listOrders, { path: '/api/admin/payments/orders', query });

  return (
    <Panel>
      <div className="flex flex-col gap-3 border-b border-zinc-100 px-5 py-4 xl:flex-row xl:items-center xl:justify-between dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="status" options={PAYMENT_STATUS_FILTERS} label="Payment status" />
        <SearchForm basePath={BASE_PATH} query={query} param="userId" placeholder="Customer user ID (exact)" label="Filter by customer user ID" />
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Payment orders"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.orderId}
            empty={{
              title: query.userId || query.status ? 'No payments match these filters' : 'No payments yet',
              description: query.userId || query.status ? <ClearFilters basePath={BASE_PATH} /> : 'Orders appear here when customers start a coin purchase.',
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

const COLUMNS: Column<AdminOrder>[] = [
  {
    key: 'order',
    header: 'Order',
    cell: (row) => (
      <div className="min-w-0">
        <Link href={`${BASE_PATH}/${row.orderId}`} prefetch={false} className="font-mono text-xs font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          {row.orderId}
        </Link>
        <p className="text-xs text-zinc-500">{row.packageName ?? 'Package'}</p>
      </div>
    ),
  },
  { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  {
    key: 'amount',
    header: 'Amount',
    align: 'right',
    cell: (row) => (
      <div>
        <span>{formatPaise(row.amountPaise)}</span>
        {row.refundedPaise > 0 ? <p className="text-xs text-zinc-500">{formatPaise(row.refundedPaise)} refunded</p> : null}
      </div>
    ),
  },
  {
    key: 'coins',
    header: 'Coins',
    align: 'right',
    hideBelow: 'sm',
    cell: (row) => (
      <span>
        {formatCount(row.coins)}
        {row.bonusCoins > 0 ? <span className="text-zinc-500"> +{formatCount(row.bonusCoins)} bonus</span> : null}
      </span>
    ),
  },
  { key: 'customer', header: 'Customer', hideBelow: 'md', cell: (row) => <span className="font-mono text-xs">{row.userId}</span> },
  { key: 'provider', header: 'Provider', hideBelow: 'lg', cell: (row) => row.provider },
  { key: 'created', header: 'Created', hideBelow: 'md', cell: (row) => <time dateTime={row.createdAt} title={formatDateTime(row.createdAt)}>{formatRelative(row.createdAt)}</time> },
];
