import type { Metadata } from 'next';
import { Suspense } from 'react';
import { adminPricingHandlers } from '@/server/marketplace-routes';
import { AdminOnly } from '../../_components/admin-only';
import { PricingForm } from '../../_components/pricing-form';
import { KeyValueList } from '../../_components/ui/data-display';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Callout } from '../../_components/ui/review';
import { DetailSkeleton, EmptyState, ErrorState, PageHeaderSkeleton } from '../../_components/ui/states';
import { Badge } from '../../_components/ui/status-badge';
import type { AdminPricingOverview, AdminPricingVersion } from '../../_lib/finance-types';
import { formatBps, formatDateTime, formatPaise } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { adminActorLabel } from '../../_lib/review-labels';

export const metadata: Metadata = { title: 'Pricing' };

export default function PricingPage() {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <DetailSkeleton />
        </>
      }
    >
      <PageHeader
        title="Pricing"
        description="Global call rates in coins, the value of a coin, and the platform commission. Every change creates a new version; a call keeps the version it started with."
      />
      <Suspense fallback={<DetailSkeleton />}>
        <PricingContent />
      </Suspense>
    </AdminOnly>
  );
}

async function PricingContent() {
  const result = await invokeAdminRead<AdminPricingOverview>(adminPricingHandlers.get, { path: '/api/admin/pricing' });
  if (!result.ok) return <ErrorState error={result.error} retryHref="/admin/pricing" />;

  const { current, scheduled, latestVersion, history } = result.data;
  // New versions start from the latest one (possibly scheduled), since they cannot take effect before it.
  const base = history[0] ?? current;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Panel
          className="lg:col-span-2"
          title="In effect now"
          actions={current ? <Badge tone="success">Version {current.version}</Badge> : <Badge tone="warning">Not configured</Badge>}
        >
          {current === null ? (
            <EmptyState title="No pricing is in effect" description="Paid calls cannot start until a pricing version is in effect. Create the first version below." />
          ) : (
            <VersionDetails version={current} />
          )}
        </Panel>

        <Panel title="Billing modes" description="Decided by the server when a call starts; kept for the whole call.">
          <dl className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {BILLING_MODES.map((mode) => (
              <div key={mode.name} className="px-5 py-3">
                <dt className="font-medium text-zinc-900 dark:text-zinc-100">{mode.name}</dt>
                <dd className="mt-0.5 text-zinc-500 dark:text-zinc-400">{mode.description}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      </div>

      {scheduled.length > 0 ? (
        <Callout tone="warning" title={`${scheduled.length === 1 ? 'A version is' : `${scheduled.length} versions are`} scheduled`}>
          {scheduled.map((v) => `Version ${v.version} takes effect ${formatDateTime(v.effectiveFrom)}.`).join(' ')} A new version cannot take effect before the
          latest one.
        </Callout>
      ) : null}

      <Panel
        title="New pricing version"
        description={base ? `Prefilled from version ${base.version}. Change the values, then review before saving.` : 'Enter the first pricing version.'}
      >
        <PricingForm base={base} latestVersion={latestVersion} />
      </Panel>

      <Panel title="History" description="The latest 50 versions, newest first.">
        <DataTable caption="Pricing history" columns={HISTORY_COLUMNS} rows={history} rowKey={(v) => v.id} empty={{ title: 'No pricing versions yet' }} />
      </Panel>
    </div>
  );
}

function VersionDetails({ version }: { version: AdminPricingVersion }) {
  return (
    <KeyValueList
      items={[
        { label: 'Audio calls', value: `${version.audioCoinsPerMinute.toLocaleString('en-IN')} coins per minute` },
        { label: 'Video calls', value: `${version.videoCoinsPerMinute.toLocaleString('en-IN')} coins per minute` },
        { label: 'Coin value', value: `${formatPaise(version.coinValuePaise)} per coin` },
        { label: 'Platform commission', value: formatBps(version.platformCommissionBps) },
        { label: 'Host share', value: formatBps(version.hostShareBps) },
        { label: 'Billing interval', value: `${version.billingIntervalSeconds} seconds, charged per started interval` },
        { label: 'Effective from', value: formatDateTime(version.effectiveFrom) },
        { label: 'Set by', value: `${adminActorLabel(version.createdBy)} · ${formatDateTime(version.createdAt)}` },
        { label: 'Reason', value: version.reason },
      ]}
    />
  );
}

/** The server's billing modes (`BillingMode` in src/server/pricing/pricing-rules.ts), described for admins. */
const BILLING_MODES = [
  { name: 'Free (qualification)', description: 'The host is not monetized yet. The call is free, earns nothing, and counts toward qualification.' },
  { name: 'Paid', description: 'A monetized host accepting paid calls. Billed from the pricing in effect when the call started.' },
  { name: 'Free (host choice)', description: 'A monetized host with paid calls switched off. Free, earns nothing, does not count toward qualification.' },
];

const HISTORY_COLUMNS: Column<AdminPricingVersion>[] = [
  { key: 'version', header: 'Version', cell: (v) => <span className="font-medium text-zinc-900 dark:text-zinc-100">v{v.version}</span> },
  { key: 'audio', header: 'Audio', align: 'right', cell: (v) => `${v.audioCoinsPerMinute}/min` },
  { key: 'video', header: 'Video', align: 'right', cell: (v) => `${v.videoCoinsPerMinute}/min` },
  { key: 'coin', header: 'Coin value', align: 'right', hideBelow: 'sm', cell: (v) => formatPaise(v.coinValuePaise) },
  { key: 'commission', header: 'Commission', align: 'right', hideBelow: 'sm', cell: (v) => formatBps(v.platformCommissionBps) },
  { key: 'interval', header: 'Interval', align: 'right', hideBelow: 'md', cell: (v) => `${v.billingIntervalSeconds} s` },
  { key: 'effective', header: 'Effective from', hideBelow: 'md', cell: (v) => formatDateTime(v.effectiveFrom) },
  { key: 'reason', header: 'Reason', hideBelow: 'lg', className: 'max-w-xs truncate', cell: (v) => <span title={v.reason}>{v.reason}</span> },
];
