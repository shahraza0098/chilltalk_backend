import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../../_components/admin-only';
import { RefundForm } from '../../../_components/refund-form';
import { ActivityTimeline, KeyValueList } from '../../../_components/ui/data-display';
import { DataTable, type Column } from '../../../_components/ui/data-table';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { DecisionPanel } from '../../../_components/ui/review';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge, StatusBadge } from '../../../_components/ui/status-badge';
import type { AdminOrderDetail, AdminOrderEvent, AdminRefund } from '../../../_lib/finance-types';
import { formatCount, formatDateTime, formatPaise, humanizeEnum } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';
import { accountLabel, eventKindLabel, orderLifecycle, safeEventFields } from '../../../_lib/money-labels';
import { adminActorLabel } from '../../../_lib/review-labels';

export const metadata: Metadata = { title: 'Payment' };

const BACK = { href: '/admin/payments', label: 'Payments' };
/** Order statuses the refund route accepts (src/server/payments/refunds.ts); used only to explain a disabled form. */
const REFUNDABLE_STATUSES = new Set(['SUCCEEDED', 'PARTIALLY_REFUNDED']);

export default function PaymentPage({ params }: { params: Promise<{ orderId: string }> }) {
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
            <PageHeader title="Payment" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <Payment params={params} />
      </Suspense>
    </AdminOnly>
  );
}

async function Payment({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const result = await invokeAdminRead<AdminOrderDetail>(adminPaymentHandlers.getOrder, {
    path: `/api/admin/payments/orders/${encodeURIComponent(orderId)}`,
    params: { orderId },
  });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Payment" back={BACK} />
        <ErrorState error={result.error} retryHref={`/admin/payments/${encodeURIComponent(orderId)}`} />
      </>
    );
  }

  const { order, refunds, events, journals } = result.data;
  const refundable = REFUNDABLE_STATUSES.has(order.status);
  const inFlight = refunds.some((r) => r.status === 'REQUESTED' || r.status === 'PROCESSING');

  return (
    <>
      <PageHeader
        back={BACK}
        title={<span className="font-mono text-xl">{order.orderId}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={order.status} />
            <span>
              {formatPaise(order.amountPaise)} · {order.packageName ?? 'Package'}
            </span>
            <span>· Created {formatDateTime(order.createdAt)}</span>
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Panel title="Order">
            <KeyValueList
              items={[
                { label: 'Amount', value: `${formatPaise(order.amountPaise)} (${order.currency})` },
                { label: 'Refunded so far', value: formatPaise(order.refundedPaise) },
                {
                  label: 'Coins credited',
                  value: (
                    <span>
                      {formatCount(order.coins)} paid coins{order.bonusCoins > 0 ? ` + ${formatCount(order.bonusCoins)} bonus coins` : ''}
                    </span>
                  ),
                },
                { label: 'Package', value: `${order.packageName ?? '—'}${order.packageVersion ? ` (version ${order.packageVersion})` : ''}` },
                { label: 'Status', value: <StatusBadge status={order.status} /> },
                { label: 'Failure reason', value: order.failureReason ? humanizeEnum(order.failureReason) : '—' },
                { label: 'Created', value: formatDateTime(order.createdAt) },
                { label: 'Paid', value: formatDateTime(order.succeededAt) },
                { label: 'Expires', value: order.status === 'CREATED' || order.status === 'PENDING' ? formatDateTime(order.expiresAt) : '—' },
              ]}
            />
          </Panel>

          <Panel title="Payment provider" description="References for looking the payment up with the provider. No credentials or raw provider data are stored.">
            <KeyValueList
              items={[
                { label: 'Provider', value: order.provider === 'sandbox' ? <span className="flex items-center gap-2">sandbox <Badge tone="warning">Test payments, no money</Badge></span> : order.provider },
                { label: 'Provider order', value: <span className="font-mono text-xs break-all">{order.providerOrderId ?? '—'}</span> },
                { label: 'Provider payment', value: <span className="font-mono text-xs break-all">{order.providerPaymentId ?? '—'}</span> },
              ]}
            />
          </Panel>

          <Panel title="Customer" description="Shown by user ID only. Name and contact details are not needed to manage this payment.">
            <KeyValueList
              items={[
                { label: 'User ID', value: <span className="font-mono text-xs">{order.userId}</span> },
                {
                  label: 'Wallet',
                  value: (
                    <Link href={`/admin/wallets?userId=${encodeURIComponent(order.userId)}`} prefetch={false} className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                      Open wallet and ledger
                    </Link>
                  ),
                },
              ]}
            />
          </Panel>

          <section id="refunds">
            <Panel title="Refunds" description="Every refund requested for this order, with the coins the server took back.">
              <DataTable caption="Refunds" columns={REFUND_COLUMNS} rows={refunds} rowKey={(r) => r.refundId} empty={{ title: 'No refunds for this order' }} />
            </Panel>
          </section>

          <Panel title="Provider events" description="Notifications from the payment provider about this order. Only identifiers, amounts and status are shown.">
            {events.length === 0 ? (
              <p className="px-5 py-6 text-sm text-zinc-500">No provider events recorded.</p>
            ) : (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {events.map((event) => (
                  <EventRow key={event.eventRowId} event={event} />
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Accounting journal" description="Double-entry paise journal for this order and its refunds, as posted by the server. Read-only.">
            {journals.length === 0 ? (
              <p className="px-5 py-6 text-sm text-zinc-500">Nothing posted. Journals are written only when money actually moves (a captured payment or a succeeded refund).</p>
            ) : (
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {journals.map((journal) => (
                  <div key={journal.journalId} className="px-5 py-4">
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{journal.description ?? journal.sourceType}</p>
                    <p className="text-xs text-zinc-500">
                      {formatDateTime(journal.createdAt)} · {journal.sourceType} <span className="font-mono">{journal.sourceId}</span>
                    </p>
                    <table className="mt-2 w-full text-left text-sm">
                      <thead>
                        <tr className="text-xs uppercase tracking-wide text-zinc-500">
                          <th className="py-1 font-medium">Account</th>
                          <th className="py-1 text-right font-medium">Debit</th>
                          <th className="py-1 text-right font-medium">Credit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {journal.lines.map((line, index) => (
                          <tr key={`${line.accountCode}-${index}`}>
                            <td className="py-1 pr-3">
                              {accountLabel(line.accountCode)}
                              <span className="block font-mono text-[11px] text-zinc-400">{line.accountCode}</span>
                            </td>
                            <td className="py-1 text-right tabular-nums">{line.debitPaise > 0 ? formatPaise(line.debitPaise) : ''}</td>
                            <td className="py-1 text-right tabular-nums">{line.creditPaise > 0 ? formatPaise(line.creditPaise) : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>

        <div className="space-y-6">
          <DecisionPanel
            title="Refund"
            description="Requested here, sent to the payment provider, and settled only when the provider confirms."
            unavailable={
              !refundable
                ? `This order is ${humanizeEnum(order.status).toLowerCase()}. Only paid or partly refunded orders can be refunded.`
                : inFlight
                  ? 'A refund for this order is still in progress. Another can be requested, within what unspent coins cover.'
                  : null
            }
          />
          <Panel>
            <div className="p-5">
              <RefundForm order={order} canRequest={refundable} unavailableReason={refundable ? null : 'Only paid or partly refunded orders can be refunded.'} />
            </div>
          </Panel>

          <Panel title="Lifecycle">
            <ActivityTimeline items={orderLifecycle(result.data)} />
          </Panel>
        </div>
      </div>
    </>
  );
}

function EventRow({ event }: { event: AdminOrderEvent }) {
  const fields = safeEventFields(event.payload);
  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{eventKindLabel(event.eventType)}</span>
        {event.signatureVerified ? <Badge tone="success">Signature verified</Badge> : <Badge>From reconciliation</Badge>}
        {event.processingError ? <Badge tone="danger">Error</Badge> : event.processedAt ? <Badge tone="neutral">Processed</Badge> : <Badge tone="warning">Not processed</Badge>}
      </div>
      <p className="mt-0.5 text-xs text-zinc-500">
        Received {formatDateTime(event.receivedAt)} · <span className="font-mono">{event.providerEventId}</span>
      </p>
      {event.processingError ? <p className="mt-1 text-sm text-red-700 dark:text-red-300">{event.processingError}</p> : null}
      {fields.length > 0 ? (
        <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f.label} className="flex gap-2">
              <dt className="text-zinc-500">{f.label}</dt>
              <dd className="font-mono break-all text-zinc-700 dark:text-zinc-300">{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

const REFUND_COLUMNS: Column<AdminRefund>[] = [
  { key: 'id', header: 'Refund', cell: (r) => <span className="font-mono text-xs">{r.refundId}</span> },
  { key: 'amount', header: 'Amount', align: 'right', cell: (r) => formatPaise(r.amountPaise) },
  { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
  {
    key: 'coins',
    header: 'Coins taken back',
    hideBelow: 'sm',
    cell: (r) => `${formatCount(r.purchasedCoinsReversed)} paid${r.bonusCoinsReversed > 0 ? ` + ${formatCount(r.bonusCoinsReversed)} bonus` : ''}`,
  },
  { key: 'reason', header: 'Reason', hideBelow: 'md', className: 'max-w-xs truncate', cell: (r) => <span title={r.reason ?? undefined}>{r.reason ?? '—'}</span> },
  { key: 'by', header: 'Requested by', hideBelow: 'lg', cell: (r) => adminActorLabel(r.requestedBy) },
  {
    key: 'when',
    header: 'Requested / settled',
    hideBelow: 'lg',
    cell: (r) => (
      <span className="text-xs">
        {formatDateTime(r.createdAt)}
        <br />
        {r.settledAt ? formatDateTime(r.settledAt) : r.failureReason ? humanizeEnum(r.failureReason) : 'Not settled'}
      </span>
    ),
  },
];
