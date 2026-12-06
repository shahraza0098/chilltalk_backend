import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../_components/admin-only';
import { ReconciliationRun } from '../../_components/reconciliation-run';
import { StatTile } from '../../_components/ui/data-display';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Callout } from '../../_components/ui/review';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton, Skeleton } from '../../_components/ui/states';
import type { AdminEventList, AdminOrderEvent, AdminOrderList, AdminRefundList } from '../../_lib/finance-types';
import { formatCount, formatDateTime, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { eventKindLabel } from '../../_lib/money-labels';

export const metadata: Metadata = { title: 'Reconciliation' };

export default function ReconciliationPage() {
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
        title="Reconciliation"
        description="Payment reconciliation brings our records in line with the payment provider when notifications were missed, and checks every wallet against its ledger."
      />
      <div className="space-y-6">
        <section aria-labelledby="status-heading">
          <div className="mb-3 flex items-baseline justify-between gap-4">
            <h2 id="status-heading" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              What is waiting <span className="font-normal text-zinc-500">· read-only</span>
            </h2>
          </div>
          <Suspense fallback={<StatusSkeleton />}>
            <ReconciliationStatus />
          </Suspense>
        </section>

        <Panel
          title="Run reconciliation"
          description="Changes records. Asks the provider about every open order and refund, applies what it reports, releases expired holds and checks wallet integrity."
        >
          <div className="space-y-4 p-5">
            <Callout tone="warning" title="This is the only action on this page, and it changes records">
              Captured orders are credited, expired orders cancelled, refunds resubmitted or settled and expired holds released. Every step is idempotent, so a
              repeated run changes nothing already settled. Nothing is run automatically: no scheduled reconciliation is configured.
            </Callout>
            <ReconciliationRun />
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Each run is recorded in the audit log with its counts. Earlier runs cannot be listed here yet: no endpoint returns them. Host earnings are checked
              separately, read-only, in{' '}
              <Link href="/admin/earnings/reconciliation" className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                earnings reconciliation
              </Link>
              .
            </p>
          </div>
        </Panel>
      </div>
    </AdminOnly>
  );
}

/** Counts from the existing list endpoints (one row each, for `total`), plus recent processing errors. */
async function ReconciliationStatus() {
  const [orders, refunds, errors] = await Promise.all([
    invokeAdminRead<AdminOrderList>(adminPaymentHandlers.listOrders, { path: '/api/admin/payments/orders', query: { status: 'CREATED,PENDING', pageSize: 1 } }),
    invokeAdminRead<AdminRefundList>(adminPaymentHandlers.listRefunds, { path: '/api/admin/payments/refunds', query: { status: 'REQUESTED,PROCESSING', pageSize: 1 } }),
    invokeAdminRead<AdminEventList>(adminPaymentHandlers.listEvents, { path: '/api/admin/payments/webhook-events', query: { errorsOnly: 'true', pageSize: 10 } }),
  ]);
  const failed = [orders, refunds, errors].find((r) => !r.ok);
  if (failed && !failed.ok) return <ErrorState error={failed.error} retryHref="/admin/reconciliation" />;
  if (!orders.ok || !refunds.ok || !errors.ok) return null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatTile
          label="Open payment orders"
          value={formatCount(orders.data.total)}
          hint="Created or pending; reconciliation asks the provider about those older than 5 minutes"
          href="/admin/payments?status=CREATED%2CPENDING"
          tone={orders.data.total > 0 ? 'attention' : 'neutral'}
        />
        <StatTile
          label="Refunds in progress"
          value={formatCount(refunds.data.total)}
          hint="Requested or processing with the provider"
          href="/admin/refunds?status=REQUESTED%2CPROCESSING"
          tone={refunds.data.total > 0 ? 'attention' : 'neutral'}
        />
        <StatTile
          label="Provider events with errors"
          value={formatCount(errors.data.total)}
          hint="Received but not applied; need a person"
          href="/admin/payments/events?errorsOnly=true"
          tone={errors.data.total > 0 ? 'attention' : 'neutral'}
        />
      </div>
      <Panel title="Recent processing errors" description="Provider events that could not be applied, newest first.">
        <DataTable caption="Provider events with processing errors" columns={ERROR_COLUMNS} rows={errors.data.items} rowKey={(e) => e.eventRowId} empty={{ title: 'No processing errors' }} />
        {errors.data.total > errors.data.items.length ? (
          <p className="border-t border-zinc-100 px-5 py-3 text-sm dark:border-zinc-800">
            <Link href="/admin/payments/events?errorsOnly=true" className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
              See all {formatCount(errors.data.total)}
            </Link>
          </p>
        ) : null}
      </Panel>
    </div>
  );
}

const ERROR_COLUMNS: Column<AdminOrderEvent>[] = [
  { key: 'event', header: 'Event', cell: (e) => eventKindLabel(e.eventType) },
  { key: 'error', header: 'Error', className: 'max-w-sm', cell: (e) => <span className="text-red-700 dark:text-red-300">{e.processingError}</span> },
  {
    key: 'order',
    header: 'Order',
    hideBelow: 'md',
    cell: (e) =>
      e.paymentOrderId ? (
        <Link href={`/admin/payments/${e.paymentOrderId}`} prefetch={false} className="font-mono text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          {e.paymentOrderId}
        </Link>
      ) : (
        '—'
      ),
  },
  { key: 'received', header: 'Received', hideBelow: 'sm', cell: (e) => <time dateTime={e.receivedAt} title={formatDateTime(e.receivedAt)}>{formatRelative(e.receivedAt)}</time> },
];

function StatusSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-32 rounded-2xl" />
      ))}
    </div>
  );
}
