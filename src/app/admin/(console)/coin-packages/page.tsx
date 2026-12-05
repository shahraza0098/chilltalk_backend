import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../_components/admin-only';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { ClearFilters, FilterTabs } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { StatusBadge } from '../../_components/ui/status-badge';
import type { AdminCoinPackage, AdminPackageList } from '../../_lib/finance-types';
import { formatCount, formatPaise } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { saleWindowLabel } from '../../_lib/package-labels';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';

export const metadata: Metadata = { title: 'Coin packages' };

const BASE_PATH = '/admin/coin-packages';
const QUERY_KEYS = ['status'] as const;
const STATUS_FILTERS = [
  { value: null, label: 'All' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'INACTIVE', label: 'Inactive' },
];

export default function CoinPackagesPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Coin packages"
        description="What customers can buy. Prices are in INR; only active packages within their sale window are on sale. Orders keep the terms they were created with."
        actions={
          <Link href={`${BASE_PATH}/new`} className="inline-flex items-center rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-500">
            New package
          </Link>
        }
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <PackageList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function PackageList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<AdminPackageList>(adminPaymentHandlers.listPackages, { path: '/api/admin/coin-packages', query });

  return (
    <Panel>
      <div className="border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="status" options={STATUS_FILTERS} label="Package status" />
      </div>
      {result.ok ? (
        <>
          <DataTable
            caption="Coin packages"
            columns={COLUMNS}
            rows={result.data.items}
            rowKey={(row) => row.packageId}
            empty={{
              title: query.status ? 'No packages with this status' : 'No coin packages yet',
              description: query.status ? <ClearFilters basePath={BASE_PATH} /> : 'Create the first package customers can buy.',
            }}
          />
          <p className="border-t border-zinc-100 px-5 py-3 text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            {formatCount(result.data.items.length)} {result.data.items.length === 1 ? 'package' : 'packages'}, in display order
          </p>
        </>
      ) : (
        <div className="p-5">
          <ErrorState error={result.error} retryHref={hrefWith(BASE_PATH, query, {})} />
        </div>
      )}
    </Panel>
  );
}

const COLUMNS: Column<AdminCoinPackage>[] = [
  {
    key: 'name',
    header: 'Package',
    cell: (row) => (
      <div className="min-w-0">
        <Link href={`${BASE_PATH}/${row.packageId}`} prefetch={false} className="font-medium text-zinc-900 hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400">
          {row.name}
        </Link>
        <p className="font-mono text-xs text-zinc-400">{row.packageId}</p>
      </div>
    ),
  },
  { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  { key: 'price', header: 'Price', align: 'right', cell: (row) => formatPaise(row.pricePaise) },
  { key: 'coins', header: 'Coins', align: 'right', hideBelow: 'sm', cell: (row) => formatCount(row.coins) },
  { key: 'bonus', header: 'Bonus', align: 'right', hideBelow: 'sm', cell: (row) => (row.bonusCoins > 0 ? `+${formatCount(row.bonusCoins)}` : '—') },
  { key: 'total', header: 'Total coins', align: 'right', hideBelow: 'md', cell: (row) => formatCount(row.totalCoins) },
  { key: 'window', header: 'Sale window', hideBelow: 'lg', cell: (row) => saleWindowLabel(row.effectiveFrom, row.effectiveUntil) },
  { key: 'order', header: 'Order', align: 'right', hideBelow: 'lg', cell: (row) => row.sortOrder },
  {
    key: 'open',
    header: <span className="sr-only">Open</span>,
    align: 'right',
    cell: (row) => (
      <Link href={`${BASE_PATH}/${row.packageId}`} prefetch={false} className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
        Manage<span className="sr-only"> {row.name}</span>
      </Link>
    ),
  },
];
