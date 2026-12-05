import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../../_components/admin-only';
import { DataTable, type Column } from '../../../_components/ui/data-table';
import { ClearFilters, FilterTabs, SearchForm } from '../../../_components/ui/filters';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { Pagination } from '../../../_components/ui/pagination';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge } from '../../../_components/ui/status-badge';
import type { AdminEventList, AdminOrderEvent } from '../../../_lib/finance-types';
import { formatDateTime, formatRelative } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';
import { EVENT_FILTERS, eventKindLabel, safeEventFields } from '../../../_lib/money-labels';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../../_lib/query';

export const metadata: Metadata = { title: 'Provider events' };

const BASE_PATH = '/admin/payments/events';
const QUERY_KEYS = ['errorsOnly', 'paymentOrderId', 'page'] as const;

export default function ProviderEventsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Provider events"
        back={{ href: '/admin/payments', label: 'Payments' }}
        description="Payment and refund notifications received from the payment provider, newest first. Stored and shown as identifiers, amounts and status only: never signatures or raw provider data."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <EventList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function EventList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<AdminEventList>(adminPaymentHandlers.listEvents, { path: '/api/admin/payments/webhook-events', query });

  return (
    <Panel>
      <div className="flex flex-col gap-3 border-b border-zinc-100 px-5 py-4 lg:flex-row lg:items-center lg:justify-between dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="errorsOnly" options={EVENT_FILTERS} label="Event filter" />
        <SearchForm basePath={BASE_PATH} query={query} param="paymentOrderId" placeholder="Payment order ID (exact)" label="Filter by payment order ID" />
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Provider events"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.eventRowId}
            empty={{
              title: query.errorsOnly ? 'No events with processing errors' : 'No provider events',
              description: query.errorsOnly || query.paymentOrderId ? <ClearFilters basePath={BASE_PATH} /> : undefined,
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

const COLUMNS: Column<AdminOrderEvent>[] = [
  {
    key: 'event',
    header: 'Event',
    cell: (row) => (
      <div>
        <p className="font-medium text-zinc-900 dark:text-zinc-100">{eventKindLabel(row.eventType)}</p>
        <p className="font-mono text-xs text-zinc-400">{row.providerEventId}</p>
      </div>
    ),
  },
  {
    key: 'state',
    header: 'State',
    cell: (row) =>
      row.processingError ? (
        <span>
          <Badge tone="danger">Error</Badge>
          <span className="mt-1 block max-w-xs text-xs text-red-700 dark:text-red-300">{row.processingError}</span>
        </span>
      ) : row.processedAt ? (
        <Badge>Processed</Badge>
      ) : (
        <Badge tone="warning">Not processed</Badge>
      ),
  },
  { key: 'amount', header: 'Amount', align: 'right', hideBelow: 'sm', cell: (row) => safeEventFields(row.payload).find((f) => f.label === 'Amount')?.value ?? '—' },
  { key: 'source', header: 'Source', hideBelow: 'md', cell: (row) => (row.signatureVerified ? <Badge tone="success">Signed webhook</Badge> : <Badge>Reconciliation</Badge>) },
  {
    key: 'order',
    header: 'Order',
    hideBelow: 'md',
    cell: (row) =>
      row.paymentOrderId ? (
        <Link href={`/admin/payments/${row.paymentOrderId}`} prefetch={false} className="font-mono text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          {row.paymentOrderId}
        </Link>
      ) : (
        '—'
      ),
  },
  { key: 'received', header: 'Received', hideBelow: 'lg', cell: (row) => <time dateTime={row.receivedAt} title={formatDateTime(row.receivedAt)}>{formatRelative(row.receivedAt)}</time> },
];
