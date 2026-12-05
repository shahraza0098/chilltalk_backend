import type { Metadata } from 'next';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../../_components/admin-only';
import { PackageForm } from '../../../_components/package-form';
import { ConfirmActionDialog } from '../../../_components/ui/confirm-action-dialog';
import { KeyValueList } from '../../../_components/ui/data-display';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { DecisionPanel } from '../../../_components/ui/review';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { StatusBadge } from '../../../_components/ui/status-badge';
import type { AdminPackageList } from '../../../_lib/finance-types';
import { formatCount, formatDateTime, formatPaise } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';
import { saleWindowLabel } from '../../../_lib/package-labels';

export const metadata: Metadata = { title: 'Coin package' };

const BACK = { href: '/admin/coin-packages', label: 'Coin packages' };

export default function CoinPackagePage({ params }: { params: Promise<{ packageId: string }> }) {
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
            <PageHeader title="Coin package" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <CoinPackage params={params} />
      </Suspense>
    </AdminOnly>
  );
}

async function CoinPackage({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  // There is no single-package endpoint; the admin list returns every package (unpaginated).
  const result = await invokeAdminRead<AdminPackageList>(adminPaymentHandlers.listPackages, { path: '/api/admin/coin-packages', query: { status: 'ALL' } });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Coin package" back={BACK} />
        <ErrorState error={result.error} retryHref={`/admin/coin-packages/${encodeURIComponent(packageId)}`} />
      </>
    );
  }
  const pkg = result.data.items.find((item) => item.packageId === packageId);
  if (pkg === undefined) {
    return (
      <>
        <PageHeader title="Coin package" back={BACK} />
        <ErrorState error={{ status: 404, code: 'PACKAGE_NOT_FOUND', message: 'Coin package not found.' }} />
      </>
    );
  }

  const endpoint = `/api/admin/coin-packages/${pkg.packageId}`;
  const reason = { field: 'reason' as const, label: 'Reason', required: true, hint: 'Recorded in the audit log. Customers do not see it.' };

  return (
    <>
      <PageHeader
        back={BACK}
        title={pkg.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={pkg.status} />
            <span>Version {pkg.version}</span>
            <span className="font-mono text-xs text-zinc-400">{pkg.packageId}</span>
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Panel title="Package">
            <KeyValueList
              items={[
                { label: 'Price', value: `${formatPaise(pkg.pricePaise)} (${pkg.currency})` },
                { label: 'Coins', value: formatCount(pkg.coins) },
                { label: 'Bonus coins', value: pkg.bonusCoins > 0 ? formatCount(pkg.bonusCoins) : 'None' },
                { label: 'Total coins credited', value: formatCount(pkg.totalCoins) },
                { label: 'Description', value: pkg.description ?? '—' },
                { label: 'Sale window', value: saleWindowLabel(pkg.effectiveFrom, pkg.effectiveUntil) },
                { label: 'Display order', value: pkg.sortOrder },
                { label: 'Created', value: formatDateTime(pkg.createdAt) },
                { label: 'Last updated', value: formatDateTime(pkg.updatedAt) },
              ]}
            />
          </Panel>

          <Panel title="Edit package" description="Only changed fields are sent, with the version you loaded. Orders already created keep their terms.">
            <PackageForm pkg={pkg} />
          </Panel>
        </div>

        <div className="space-y-6">
          <DecisionPanel
            title="Availability"
            description={
              pkg.status === 'ACTIVE'
                ? 'Active: on sale to customers within its sale window.'
                : pkg.status === 'DRAFT'
                  ? 'Draft: not on sale.'
                  : 'Inactive: not on sale.'
            }
          >
            {pkg.status === 'ACTIVE' ? (
              <ConfirmActionDialog
                triggerLabel="Deactivate"
                triggerTone="danger"
                title={`Deactivate ${pkg.name}`}
                description="Customers can no longer buy this package. Orders already created are not affected."
                endpoint={endpoint}
                method="PATCH"
                payload={{ expectedVersion: pkg.version, status: 'INACTIVE' }}
                reason={reason}
                confirmLabel="Deactivate package"
                successMessage="Package deactivated."
              />
            ) : (
              <ConfirmActionDialog
                triggerLabel="Activate"
                title={`Activate ${pkg.name}`}
                description={`Customers can buy this package for ${formatPaise(pkg.pricePaise)} (${formatCount(pkg.totalCoins)} coins) within its sale window: ${saleWindowLabel(pkg.effectiveFrom, pkg.effectiveUntil)}.`}
                checklist={['The price, coins and bonus coins are correct.', 'The name and description are ready for customers.']}
                endpoint={endpoint}
                method="PATCH"
                payload={{ expectedVersion: pkg.version, status: 'ACTIVE' }}
                reason={reason}
                confirmText="ACTIVATE"
                confirmLabel="Activate package"
                successMessage="Package activated."
              />
            )}
          </DecisionPanel>
        </div>
      </div>
    </>
  );
}
