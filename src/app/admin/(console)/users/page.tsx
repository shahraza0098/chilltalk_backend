import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { directoryHandlers } from '@/server/admin-directory/directory-routes';
import { AdminOnly } from '../../_components/admin-only';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs, SearchForm } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { Badge, StatusBadge } from '../../_components/ui/status-badge';
import type { AdminUserList, AdminUserListItem } from '../../_lib/directory-types';
import { formatDateTime, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';

export const metadata: Metadata = { title: 'Users' };

const BASE_PATH = '/admin/users';
const QUERY_KEYS = ['q', 'status', 'kind', 'role', 'sort', 'page'] as const;

const STATUS_FILTERS = [
  { value: null, label: 'All statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'BLOCKED', label: 'Blocked' },
];
const KIND_FILTERS = [
  { value: null, label: 'Everyone' },
  { value: 'host', label: 'With host profile' },
  { value: 'customer', label: 'Customers only' },
];
const ROLE_FILTERS = [
  { value: null, label: 'Any role' },
  { value: 'ADMIN', label: 'Administrators' },
];
const SORT_OPTIONS = [
  { value: null, label: 'Newest' },
  { value: 'createdAt', label: 'Oldest' },
  { value: 'name', label: 'Name' },
];

export default function UsersPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Users"
        description="Every account, customers and hosts alike. Read-only: contact details are masked, and accounts cannot be changed from here."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <UserList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function UserList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<AdminUserList>(directoryHandlers.listUsers, { path: '/api/admin/users', query });
  const filtered = Boolean(query.q || query.status || query.kind || query.role);

  return (
    <Panel>
      <div className="space-y-3 border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <FilterTabs basePath={BASE_PATH} query={query} param="status" options={STATUS_FILTERS} label="Account status" />
          <SearchForm basePath={BASE_PATH} query={query} placeholder="User ID, exact email or phone, or name" label="Search users" />
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <FilterTabs basePath={BASE_PATH} query={query} param="kind" options={KIND_FILTERS} label="Account type" />
          <FilterTabs basePath={BASE_PATH} query={query} param="role" options={ROLE_FILTERS} label="Role" />
          <FilterTabs basePath={BASE_PATH} query={query} param="sort" options={SORT_OPTIONS} label="Sort order" />
        </div>
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Users"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.userId}
            empty={{ title: filtered ? 'No users match these filters' : 'No users yet', description: filtered ? <ClearFilters basePath={BASE_PATH} /> : undefined }}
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

const COLUMNS: Column<AdminUserListItem>[] = [
  {
    key: 'user',
    header: 'User',
    cell: (row) => (
      <div className="min-w-0">
        <Link href={`${BASE_PATH}/${row.userId}`} prefetch={false} className="font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          <span data-sensitive>{row.displayName}</span>
        </Link>
        <p className="font-mono text-xs text-zinc-400">{row.userId}</p>
      </div>
    ),
  },
  { key: 'email', header: 'Email', hideBelow: 'md', cell: (row) => <span data-sensitive className="text-zinc-500">{row.email ?? '—'}</span> },
  {
    key: 'status',
    header: 'Status',
    cell: (row) => (
      <span className="flex flex-wrap gap-1">
        <StatusBadge status={row.status} />
        {row.deleted ? <Badge tone="danger">Deleted</Badge> : null}
        {row.role === 'ADMIN' ? <Badge tone="accent">Admin</Badge> : null}
      </span>
    ),
  },
  {
    key: 'host',
    header: 'Host profile',
    hideBelow: 'sm',
    cell: (row) => (row.host ? <StatusBadge status={row.host.applicationStatus} /> : <span className="text-zinc-400">None</span>),
  },
  { key: 'joined', header: 'Joined', hideBelow: 'lg', cell: (row) => <time dateTime={row.createdAt} title={formatDateTime(row.createdAt)}>{formatRelative(row.createdAt)}</time> },
];
