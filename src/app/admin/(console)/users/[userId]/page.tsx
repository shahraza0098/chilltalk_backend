import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { directoryHandlers } from '@/server/admin-directory/directory-routes';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../../_components/admin-only';
import { KeyValueList, StatTile } from '../../../_components/ui/data-display';
import { DataTable, type Column } from '../../../_components/ui/data-table';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { CheckList } from '../../../_components/ui/review';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge, StatusBadge } from '../../../_components/ui/status-badge';
import type { AdminUserCall, AdminUserDetail } from '../../../_lib/directory-types';
import type { AdminOrder, AdminOrderList, AdminWallet } from '../../../_lib/finance-types';
import { formatCount, formatDate, formatDateTime, formatDuration, formatPaise, formatRelative, humanizeEnum } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';

export const metadata: Metadata = { title: 'User' };

const BACK = { href: '/admin/users', label: 'Users' };

const DISCOVERY_GAPS: Record<string, string> = {
  APPLICATION_NOT_APPROVED: 'Host application not approved',
  KYC_NOT_APPROVED: 'KYC not approved',
  ACCOUNT_RESTRICTED: 'Account suspended, blocked or deleted',
  REMOVED_BY_ADMIN: 'Removed from discovery by an administrator',
  BIO_MISSING: 'Bio missing',
  LANGUAGES_MISSING: 'No languages',
  PHOTO_MISSING: 'No profile photo',
  MONETIZATION_SUSPENDED: 'Monetization suspended',
};

export default function UserPage({ params }: { params: Promise<{ userId: string }> }) {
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
            <PageHeader title="User" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <UserDetail params={params} />
      </Suspense>
    </AdminOnly>
  );
}

async function UserDetail({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  const path = encodeURIComponent(userId);
  const [result, wallet, payments] = await Promise.all([
    invokeAdminRead<AdminUserDetail>(directoryHandlers.getUser, { path: `/api/admin/users/${path}`, params: { userId } }),
    invokeAdminRead<AdminWallet>(adminPaymentHandlers.getWallet, { path: `/api/admin/wallets/${path}`, params: { userId } }),
    invokeAdminRead<AdminOrderList>(adminPaymentHandlers.listOrders, { path: '/api/admin/payments/orders', query: { userId, pageSize: 5 } }),
  ]);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="User" back={BACK} />
        <ErrorState error={result.error} retryHref={`/admin/users/${path}`} />
      </>
    );
  }
  const { user, capabilities, host, calls } = result.data;

  return (
    <>
      <PageHeader
        back={BACK}
        title={<span data-sensitive>{user.displayName}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={user.status} />
            {user.deleted ? <Badge tone="danger">Deleted</Badge> : null}
            {user.role === 'ADMIN' ? <Badge tone="accent">Administrator</Badge> : null}
            <span>Joined {formatDate(user.createdAt)}</span>
            <span className="font-mono text-xs text-zinc-400">{user.userId}</span>
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Panel title="Profile" description="Contact details are masked. Accounts cannot be changed from the console.">
            <KeyValueList
              items={[
                { label: 'Name', value: <span data-sensitive>{user.displayName}</span> },
                { label: 'Email', value: <span data-sensitive>{user.email ?? '—'}</span> },
                { label: 'Phone', value: <span data-sensitive>{user.phone ?? '—'}</span> },
                { label: 'Date of birth', value: user.dateOfBirthProvided ? (user.ageVerified ? 'Provided, age verified' : 'Provided, not verified') : 'Not provided' },
                { label: 'Role', value: humanizeEnum(user.role) },
                { label: 'Account status', value: <StatusBadge status={user.status} /> },
                { label: 'Joined', value: formatDateTime(user.createdAt) },
                { label: 'Deleted', value: user.deletedAt ? formatDateTime(user.deletedAt) : 'No' },
              ]}
            />
          </Panel>

          {/* Customer and host capabilities side by side, so one is not mistaken for the other. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Panel title="As a customer" description="Every account can buy coins and call hosts while in good standing.">
              <CheckList items={[{ label: 'Account in good standing', ok: capabilities.customer.accountInGoodStanding }]} />
            </Panel>
            <Panel title="As a host" description={host ? 'Optional host profile. Each step is reviewed separately.' : 'This account has no host profile.'}>
              {capabilities.host ? (
                <CheckList
                  items={[
                    { label: 'Host application approved', ok: capabilities.host.applicationApproved },
                    { label: 'KYC approved', ok: capabilities.host.kycApproved },
                    {
                      label: 'Listed in discovery',
                      ok: capabilities.host.discoverable,
                      detail: capabilities.host.discoveryGaps.length > 0 ? capabilities.host.discoveryGaps.map((g) => DISCOVERY_GAPS[g] ?? humanizeEnum(g)).join(' · ') : undefined,
                    },
                    { label: 'Monetization active', ok: capabilities.host.monetizationActive },
                  ]}
                />
              ) : (
                <p className="px-5 py-4 text-sm text-zinc-500">Not a host.</p>
              )}
            </Panel>
          </div>

          {host ? (
            <Panel
              title="Host profile"
              actions={
                <Link href={`/admin/hosts/${host.hostId}`} prefetch={false} className="shrink-0 text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                  Open application
                </Link>
              }
            >
              <KeyValueList
                items={[
                  { label: 'Application', value: <StatusBadge status={host.applicationStatus} /> },
                  { label: 'Submitted / reviewed', value: `${formatDateTime(host.submittedAt)} / ${formatDateTime(host.reviewedAt)}` },
                  {
                    label: 'KYC',
                    value: host.kyc ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={host.kyc.status} />
                        <Link href={`/admin/kyc/${host.kyc.applicationId}`} prefetch={false} className="text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                          Open KYC review
                        </Link>
                      </span>
                    ) : (
                      'Not started'
                    ),
                  },
                  {
                    label: 'Monetization',
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        {host.monetization ? <StatusBadge status={host.monetization.status} /> : 'Not requested'}
                        <Link href={`/admin/monetization/${host.hostId}`} prefetch={false} className="text-sm text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                          Open monetization
                        </Link>
                      </span>
                    ),
                  },
                  { label: 'Discovery', value: host.removedFromDiscovery ? <Badge tone="danger">Removed by admin</Badge> : 'Not removed' },
                  { label: 'Rating', value: host.rating.count > 0 ? `${host.rating.average} from ${formatCount(host.rating.count)} ratings` : 'No ratings' },
                ]}
              />
            </Panel>
          ) : null}

          <Panel title="Recent calls" description={`${formatCount(calls.asCustomer)} as a customer${host ? `, ${formatCount(calls.asHost)} as a host` : ''}. The latest ten, newest first.`}>
            <DataTable caption="Recent calls" columns={CALL_COLUMNS} rows={calls.recent} rowKey={(c) => c.callId} empty={{ title: 'No calls' }} />
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel
            title="Wallet"
            actions={
              <Link href={`/admin/wallets?userId=${path}`} prefetch={false} className="shrink-0 text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                Open wallet
              </Link>
            }
          >
            {wallet.ok ? (
              <div className="grid grid-cols-2 gap-3 p-4">
                <StatTile label="Available" value={formatCount(wallet.data.availableCoins)} />
                <StatTile label="Held" value={formatCount(wallet.data.heldCoins)} />
                <StatTile label="Paid coins" value={formatCount(wallet.data.paidCoins)} />
                <StatTile label="Bonus coins" value={formatCount(wallet.data.bonusCoins)} />
              </div>
            ) : wallet.error.code === 'WALLET_NOT_FOUND' ? (
              <p className="px-5 py-4 text-sm text-zinc-500">No wallet yet. One is created when the customer first receives coins.</p>
            ) : (
              <div className="p-4">
                <ErrorState error={wallet.error} compact />
              </div>
            )}
          </Panel>

          <Panel
            title="Recent payments"
            actions={
              <Link href={`/admin/payments?userId=${path}`} prefetch={false} className="shrink-0 text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                All payments
              </Link>
            }
          >
            {payments.ok ? (
              payments.data.items.length === 0 ? (
                <p className="px-5 py-4 text-sm text-zinc-500">No payments.</p>
              ) : (
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {payments.data.items.map((order) => (
                    <PaymentRow key={order.orderId} order={order} />
                  ))}
                  {payments.data.total > payments.data.items.length ? <li className="px-5 py-2 text-xs text-zinc-500">{formatCount(payments.data.total)} in total</li> : null}
                </ul>
              )
            ) : (
              <div className="p-4">
                <ErrorState error={payments.error} compact />
              </div>
            )}
          </Panel>

          <Panel title="Audit trail">
            <ul className="space-y-2 px-5 py-4 text-sm">
              <li>
                <Link href={`/admin/audit?entityId=${path}`} prefetch={false} className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                  Actions on this account and its wallet
                </Link>
              </li>
              {host ? (
                <li>
                  <Link href={`/admin/audit?entityId=${encodeURIComponent(host.hostId)}`} prefetch={false} className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                    Actions on the host profile
                  </Link>
                </li>
              ) : null}
              {user.role === 'ADMIN' ? (
                <li>
                  <Link href={`/admin/audit?actorId=${path}`} prefetch={false} className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                    Actions taken by this administrator
                  </Link>
                </li>
              ) : null}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}

function PaymentRow({ order }: { order: AdminOrder }) {
  return (
    <li className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
      <div className="min-w-0">
        <Link href={`/admin/payments/${order.orderId}`} prefetch={false} className="font-mono text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          {order.orderId}
        </Link>
        <p className="text-xs text-zinc-500">
          {order.packageName ?? 'Package'} · {formatRelative(order.createdAt)}
        </p>
      </div>
      <div className="text-right">
        <p className="tabular-nums">{formatPaise(order.amountPaise)}</p>
        <StatusBadge status={order.status} />
      </div>
    </li>
  );
}

const CALL_COLUMNS: Column<AdminUserCall>[] = [
  { key: 'when', header: 'When', cell: (c) => <time dateTime={c.requestedAt} title={formatDateTime(c.requestedAt)}>{formatRelative(c.requestedAt)}</time> },
  { key: 'role', header: 'As', cell: (c) => <Badge tone={c.role === 'HOST' ? 'accent' : 'info'}>{c.role === 'HOST' ? 'Host' : 'Customer'}</Badge> },
  { key: 'type', header: 'Type', hideBelow: 'sm', cell: (c) => humanizeEnum(c.callType) },
  { key: 'status', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
  { key: 'billing', header: 'Billing', hideBelow: 'md', cell: (c) => humanizeEnum(c.billingMode) },
  { key: 'duration', header: 'Duration', align: 'right', hideBelow: 'sm', cell: (c) => formatDuration(c.durationSeconds) },
  { key: 'coins', header: 'Coins charged', align: 'right', hideBelow: 'md', cell: (c) => formatCount(c.chargedCoins) },
];
