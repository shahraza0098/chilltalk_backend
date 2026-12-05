import type { Metadata } from 'next';
import { Suspense } from 'react';
import { profileModerationHandlers, hostReviewHandlers } from '@/server/host-review/host-review-routes';
import { adminKycHandlers } from '@/server/kyc/kyc-routes';
import { adminMonetizationHandlers } from '@/server/marketplace-routes';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../_components/admin-only';
import { NAV_GROUPS, isNavItemAvailable } from '../_components/nav';
import { StatTile } from '../_components/ui/data-display';
import { PageHeader, Panel } from '../_components/ui/page-header';
import { ErrorState, PageHeaderSkeleton, Skeleton } from '../_components/ui/states';
import { Badge } from '../_components/ui/status-badge';
import type { AdminPage } from '../_lib/admin-api';
import { formatCount } from '../_lib/format';
import { invokeAdminRead, type AdminReadHandler, type AdminReadOptions } from '../_lib/invoke-admin-read';

export const metadata: Metadata = { title: 'Overview' };

type Queue = { label: string; hint: string; handler: AdminReadHandler; read: AdminReadOptions; href?: string };

/**
 * Work waiting for an administrator. Each count is the `total` of an existing admin list endpoint
 * (one item requested), read in-process so `requireAdmin` and the endpoint's own filters apply.
 */
const QUEUES: Queue[] = [
  { label: 'Host applications', hint: 'Pending or under review', handler: hostReviewHandlers.list, read: { path: '/api/admin/hosts', query: { pageSize: 1 } }, href: '/admin/hosts' },
  { label: 'KYC applications', hint: 'Pending or under review', handler: adminKycHandlers.list, read: { path: '/api/admin/kyc', query: { pageSize: 1 } }, href: '/admin/kyc' },
  { label: 'Profile changes', hint: 'Awaiting moderation', handler: profileModerationHandlers.list, read: { path: '/api/admin/host-profile-changes', query: { pageSize: 1 } } },
  { label: 'Monetization requests', hint: 'Pending review', handler: adminMonetizationHandlers.list, read: { path: '/api/admin/monetization', query: { pageSize: 1 } }, href: '/admin/monetization' },
  {
    label: 'Open refunds',
    hint: 'Requested or processing',
    handler: adminPaymentHandlers.listRefunds,
    read: { path: '/api/admin/payments/refunds', query: { status: 'REQUESTED,PROCESSING', pageSize: 1 } },
    href: '/admin/refunds?status=REQUESTED%2CPROCESSING',
  },
  {
    label: 'Webhook errors',
    hint: 'Payment events that failed processing',
    handler: adminPaymentHandlers.listEvents,
    read: { path: '/api/admin/payments/webhook-events', query: { errorsOnly: 'true', pageSize: 1 } },
    href: '/admin/payments/events?errorsOnly=true',
  },
];

export default function OverviewPage() {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {QUEUES.map((queue) => (
              <Skeleton key={queue.read.path + JSON.stringify(queue.read.query)} className="h-32 rounded-2xl" />
            ))}
          </div>
        </>
      }
    >
      <PageHeader title="Overview" description="What needs an administrator's attention. Counts are live and read with your administrator session." />

      <section aria-labelledby="queues-heading">
        <h2 id="queues-heading" className="mb-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Review queues
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {QUEUES.map((queue) => (
            <Suspense key={queue.label} fallback={<QueueTileSkeleton label={queue.label} />}>
              <QueueTile queue={queue} />
            </Suspense>
          ))}
        </div>
      </section>

      <Panel title="Console modules" description="Modules are delivered in phases. Each one is built on the existing admin APIs." className="mt-8">
        <ul className="grid grid-cols-1 divide-y divide-zinc-100 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-3 dark:divide-zinc-800">
          {NAV_GROUPS.flatMap((group) => group.items)
            .filter((item) => item.href !== '/admin')
            .map((item) => (
              <li key={item.href} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="text-zinc-700 dark:text-zinc-300">{item.label}</span>
                {isNavItemAvailable(item) ? <Badge tone="success">Available</Badge> : <Badge>Phase {item.phase}</Badge>}
              </li>
            ))}
        </ul>
      </Panel>
    </AdminOnly>
  );
}

async function QueueTile({ queue }: { queue: Queue }) {
  const result = await invokeAdminRead<AdminPage<unknown>>(queue.handler, queue.read);
  if (!result.ok) {
    return (
      <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <p className="mb-3 text-sm text-zinc-500 dark:text-zinc-400">{queue.label}</p>
        <ErrorState error={result.error} compact />
      </div>
    );
  }
  const total = result.data.total;
  return <StatTile label={queue.label} value={formatCount(total)} hint={queue.hint} href={queue.href} tone={total > 0 ? 'attention' : 'neutral'} />;
}

function QueueTileSkeleton({ label }: { label: string }) {
  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900" aria-busy="true">
      <p className="text-sm text-zinc-500 dark:text-zinc-400">{label}</p>
      <Skeleton className="mt-3 h-8 w-16" />
      <Skeleton className="mt-2 h-3 w-32" />
    </div>
  );
}
