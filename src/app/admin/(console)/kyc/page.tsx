import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminKycHandlers } from '@/server/kyc/kyc-routes';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs, SearchForm } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { AdminOnly } from '../../_components/admin-only';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { StatusBadge } from '../../_components/ui/status-badge';
import { formatCount, formatDateTime, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';
import { KYC_STATUS_FILTERS, SUBMITTED_SORT_OPTIONS } from '../../_lib/review-labels';
import type { KycApplicationList, KycApplicationListItem } from '../../_lib/review-types';

export const metadata: Metadata = { title: 'KYC' };

const BASE_PATH = '/admin/kyc';
const QUERY_KEYS = ['status', 'q', 'sort', 'page'] as const;

export default function KycApplicationsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="KYC"
        description="Identity verification submitted by hosts. The list shows metadata only; documents open from an application, and every opening is recorded."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <KycApplicationsList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function KycApplicationsList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<KycApplicationList>(adminKycHandlers.list, { path: '/api/admin/kyc', query });

  return (
    <Panel>
      <div className="flex flex-col gap-3 border-b border-zinc-100 px-5 py-4 lg:flex-row lg:items-center lg:justify-between dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="status" options={KYC_STATUS_FILTERS} label="KYC status" />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <FilterTabs basePath={BASE_PATH} query={query} param="sort" options={SUBMITTED_SORT_OPTIONS} label="Sort order" />
          <SearchForm basePath={BASE_PATH} query={query} placeholder="Name, application or host id" label="Search KYC applications" />
        </div>
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="KYC applications"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.id}
            empty={{
              title: query.q ? 'No KYC applications match this search' : 'No KYC applications here',
              description: query.q || query.status ? <ClearFilters basePath={BASE_PATH} /> : 'Submitted applications appear here for review.',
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

const COLUMNS: Column<KycApplicationListItem>[] = [
  {
    key: 'host',
    header: 'Host',
    cell: (row) => (
      <div className="min-w-0">
        {/* Not prefetched: opening an application issues document links and records the access. */}
        <Link href={`${BASE_PATH}/${row.id}`} prefetch={false} className="font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          <span data-sensitive>{row.displayName ?? 'Unknown host'}</span>
        </Link>
        <p className="font-mono text-xs text-zinc-400">{row.id}</p>
      </div>
    ),
  },
  { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  { key: 'documents', header: 'Documents', align: 'right', hideBelow: 'sm', cell: (row) => formatCount(row.documentCount) },
  { key: 'submissions', header: 'Submission', align: 'right', hideBelow: 'md', cell: (row) => (row.submissionCount > 0 ? `#${row.submissionCount}` : '—') },
  { key: 'submitted', header: 'Submitted', hideBelow: 'md', cell: (row) => <time dateTime={row.submittedAt ?? undefined} title={formatDateTime(row.submittedAt)}>{formatRelative(row.submittedAt)}</time> },
  { key: 'reviewed', header: 'Reviewed', hideBelow: 'lg', cell: (row) => <time dateTime={row.reviewedAt ?? undefined} title={formatDateTime(row.reviewedAt)}>{formatRelative(row.reviewedAt)}</time> },
  {
    key: 'open',
    header: <span className="sr-only">Open</span>,
    align: 'right',
    cell: (row) => (
      <Link href={`${BASE_PATH}/${row.id}`} prefetch={false} className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
        Review<span className="sr-only"> KYC application {row.id}</span>
      </Link>
    ),
  },
];
