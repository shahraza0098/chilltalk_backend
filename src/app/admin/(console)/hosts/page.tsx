import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { hostReviewHandlers } from '@/server/host-review/host-review-routes';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs, SearchForm } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { AdminOnly } from '../../_components/admin-only';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { StatusBadge } from '../../_components/ui/status-badge';
import { formatDateTime, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';
import { HOST_STATUS_FILTERS, SUBMITTED_SORT_OPTIONS } from '../../_lib/review-labels';
import type { HostApplicationList, HostApplicationListItem } from '../../_lib/review-types';

export const metadata: Metadata = { title: 'Host applications' };

const BASE_PATH = '/admin/hosts';
const QUERY_KEYS = ['status', 'q', 'sort', 'page'] as const;

export default function HostApplicationsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Host applications"
        description="Applications to become a host. Approval needs the applicant's KYC to be approved first; it does not change KYC or start monetization."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <HostApplicationsList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function HostApplicationsList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<HostApplicationList>(hostReviewHandlers.list, { path: '/api/admin/hosts', query });

  return (
    <Panel>
      <div className="flex flex-col gap-3 border-b border-zinc-100 px-5 py-4 lg:flex-row lg:items-center lg:justify-between dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="status" options={HOST_STATUS_FILTERS} label="Application status" />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <FilterTabs basePath={BASE_PATH} query={query} param="sort" options={SUBMITTED_SORT_OPTIONS} label="Sort order" />
          <SearchForm basePath={BASE_PATH} query={query} placeholder="Search applicant name" label="Search host applications" />
        </div>
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Host applications"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.hostId}
            empty={{
              title: query.q ? 'No applications match this search' : 'No applications here',
              description: query.q || query.status ? <ClearFilters basePath={BASE_PATH} /> : 'New applications appear here when hosts submit them.',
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

const COLUMNS: Column<HostApplicationListItem>[] = [
  {
    key: 'applicant',
    header: 'Applicant',
    cell: (row) => (
      <div className="min-w-0">
        {/* Detail links are not prefetched: each opens a fresh, authorized read. */}
        <Link href={`${BASE_PATH}/${row.hostId}`} prefetch={false} className="font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          <span data-sensitive>{row.displayName ?? 'Unknown applicant'}</span>
        </Link>
        <p className="font-mono text-xs text-zinc-400">{row.hostId}</p>
      </div>
    ),
  },
  { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  { key: 'kyc', header: 'KYC', cell: (row) => <StatusBadge status={row.kycStatus} />, hideBelow: 'sm' },
  {
    key: 'account',
    header: 'Account',
    hideBelow: 'md',
    cell: (row) => (row.accountInGoodStanding ? <span className="text-zinc-500">Good standing</span> : <StatusBadge status={row.accountStatus ?? 'BLOCKED'} tone="danger" />),
  },
  { key: 'submitted', header: 'Submitted', hideBelow: 'md', cell: (row) => <time dateTime={row.submittedAt ?? undefined} title={formatDateTime(row.submittedAt)}>{formatRelative(row.submittedAt)}</time> },
  { key: 'reviewed', header: 'Reviewed', hideBelow: 'lg', cell: (row) => <time dateTime={row.reviewedAt ?? undefined} title={formatDateTime(row.reviewedAt)}>{formatRelative(row.reviewedAt)}</time> },
  {
    key: 'open',
    header: <span className="sr-only">Open</span>,
    align: 'right',
    cell: (row) => (
      <Link href={`${BASE_PATH}/${row.hostId}`} prefetch={false} className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
        Review<span className="sr-only"> application {row.hostId}</span>
      </Link>
    ),
  },
];
