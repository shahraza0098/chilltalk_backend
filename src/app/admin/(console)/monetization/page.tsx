import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminMonetizationHandlers } from '@/server/marketplace-routes';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { ProgressBar } from '../../_components/ui/review';
import { AdminOnly } from '../../_components/admin-only';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { Badge, StatusBadge } from '../../_components/ui/status-badge';
import { formatDateTime, formatDuration, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';
import { MONETIZATION_STATUS_FILTERS, qualificationPercent } from '../../_lib/review-labels';
import type { MonetizationList, MonetizationListItem } from '../../_lib/review-types';

export const metadata: Metadata = { title: 'Monetization' };

const BASE_PATH = '/admin/monetization';
const QUERY_KEYS = ['status', 'page'] as const;

export default function MonetizationPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Monetization"
        description="Approved hosts who asked to earn from paid calls. Activation is separate from KYC: an approved KYC is one of the requirements, not the activation itself."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <MonetizationList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function MonetizationList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<MonetizationList>(adminMonetizationHandlers.list, { path: '/api/admin/monetization', query });

  return (
    <Panel>
      <div className="border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="status" options={MONETIZATION_STATUS_FILTERS} label="Monetization status" />
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Monetization reviews"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.hostId}
            empty={{
              title: 'No monetization requests here',
              description: query.status ? <ClearFilters basePath={BASE_PATH} /> : 'Hosts appear here after they complete qualification and request review.',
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

const COLUMNS: Column<MonetizationListItem>[] = [
  {
    key: 'host',
    header: 'Host',
    cell: (row) => (
      <div className="min-w-0">
        <Link href={`${BASE_PATH}/${row.hostId}`} prefetch={false} className="font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          <span data-sensitive>{row.host?.displayName ?? 'Unknown host'}</span>
        </Link>
        <p className="font-mono text-xs text-zinc-400">{row.hostId}</p>
      </div>
    ),
  },
  { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  {
    key: 'eligible',
    header: 'Requirements',
    hideBelow: 'sm',
    cell: (row) => (row.eligible ? <Badge tone="success">All met</Badge> : <Badge tone="warning">Not met</Badge>),
  },
  {
    key: 'qualification',
    header: 'Qualification',
    hideBelow: 'md',
    cell: (row) => {
      const percent = qualificationPercent(row.qualification.completedSeconds, row.qualification.requiredSeconds);
      return (
        <div className="w-36">
          <ProgressBar percent={percent} label="Qualification progress" />
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {formatDuration(row.qualification.completedSeconds)} of {formatDuration(row.qualification.requiredSeconds)}
          </p>
        </div>
      );
    },
  },
  { key: 'kyc', header: 'KYC', hideBelow: 'lg', cell: (row) => (row.host ? <StatusBadge status={row.host.kycStatus} /> : '—') },
  { key: 'requested', header: 'Requested', hideBelow: 'md', cell: (row) => <time dateTime={row.requestedAt ?? undefined} title={formatDateTime(row.requestedAt)}>{formatRelative(row.requestedAt)}</time> },
  {
    key: 'open',
    header: <span className="sr-only">Open</span>,
    align: 'right',
    cell: (row) => (
      <Link href={`${BASE_PATH}/${row.hostId}`} prefetch={false} className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
        Review<span className="sr-only"> monetization for {row.hostId}</span>
      </Link>
    ),
  },
];
