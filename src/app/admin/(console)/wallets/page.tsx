import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminPaymentHandlers } from '@/server/payments-routes';
import { AdminOnly } from '../../_components/admin-only';
import { WalletAdjustmentForm } from '../../_components/wallet-adjustment-form';
import { StatTile } from '../../_components/ui/data-display';
import { DataTable, type Column } from '../../_components/ui/data-table';
import { SearchForm } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { Callout } from '../../_components/ui/review';
import { DetailSkeleton, EmptyState, ErrorState, PageHeaderSkeleton } from '../../_components/ui/states';
import { Badge } from '../../_components/ui/status-badge';
import type { AdminLedger, AdminLedgerEntry, AdminWallet } from '../../_lib/finance-types';
import { formatCount, formatDateTime, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { bucketLabel, formatCoinDelta, ledgerTypeLabel, referenceTypeLabel } from '../../_lib/money-labels';
import { pickParams, type SearchParamsRecord } from '../../_lib/query';
import { adminActorLabel } from '../../_lib/review-labels';

export const metadata: Metadata = { title: 'Wallets' };

const BASE_PATH = '/admin/wallets';
const QUERY_KEYS = ['userId', 'page'] as const;

export default function WalletsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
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
        title="Wallets"
        description="A customer's coin balance, purchase lots, holds and immutable ledger. Balances are the server's; they change only through ledger operations."
      />
      <Suspense fallback={<DetailSkeleton />}>
        <WalletLookup searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function WalletLookup({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const lookup = (
    <Panel>
      <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">Look up a wallet by the customer&apos;s user ID (shown on their payments).</p>
        <SearchForm basePath={BASE_PATH} query={query} param="userId" placeholder="Customer user ID (exact)" label="Customer user ID" />
      </div>
    </Panel>
  );
  if (!query.userId) {
    return (
      <div className="space-y-6">
        {lookup}
        <Panel>
          <EmptyState
            title="No wallet selected"
            description={
              <>
                Enter a user ID, or open a wallet from a <Link href="/admin/payments" className="font-medium text-indigo-600 dark:text-indigo-400">payment</Link>. There is no wallet list or name search yet.
              </>
            }
          />
        </Panel>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {lookup}
      <Wallet userId={query.userId} page={query.page} />
    </div>
  );
}

async function Wallet({ userId, page }: { userId: string; page?: string }) {
  const [walletResult, ledgerResult] = await Promise.all([
    invokeAdminRead<AdminWallet>(adminPaymentHandlers.getWallet, { path: `/api/admin/wallets/${encodeURIComponent(userId)}`, params: { userId } }),
    invokeAdminRead<AdminLedger>(adminPaymentHandlers.walletLedger, { path: `/api/admin/wallets/${encodeURIComponent(userId)}/transactions`, params: { userId }, query: { page } }),
  ]);
  if (!walletResult.ok) {
    if (walletResult.error.code === 'WALLET_NOT_FOUND') {
      return (
        <Callout tone="warning" title="No wallet for this user ID">
          A wallet is created the first time a customer receives coins. Check the user ID; it is matched exactly.
        </Callout>
      );
    }
    return <ErrorState error={walletResult.error} retryHref={`${BASE_PATH}?userId=${encodeURIComponent(userId)}`} />;
  }
  const wallet = walletResult.data;
  const ledgerQuery = { userId, ...(page ? { page } : {}) };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-500">
        Customer <span className="font-mono text-xs text-zinc-900 dark:text-zinc-100">{wallet.userId}</span> · wallet <span className="font-mono text-xs">{wallet.walletId}</span>
        <Link href={`/admin/payments?userId=${encodeURIComponent(wallet.userId)}`} prefetch={false} className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          Payments
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Available" value={formatCount(wallet.availableCoins)} hint="Spendable now" />
        <StatTile label="Paid coins" value={formatCount(wallet.paidCoins)} hint="Bought with money; refundable while unspent" />
        <StatTile label="Bonus coins" value={formatCount(wallet.bonusCoins)} hint="No money behind them; never refunded" />
        <StatTile label="Held" value={formatCount(wallet.heldCoins)} hint="Reserved for calls in progress" tone={wallet.heldCoins > 0 ? 'attention' : 'neutral'} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Panel title="Ledger" description="Every change to this wallet, newest first. Entries are never edited or deleted.">
            {ledgerResult.ok ? (
              <>
                <DataTable caption="Wallet ledger" columns={LEDGER_COLUMNS} rows={ledgerResult.data.items} rowKey={(e) => e.id} empty={{ title: 'No ledger entries' }} />
                <Pagination basePath={BASE_PATH} query={ledgerQuery} {...ledgerResult.data} />
              </>
            ) : (
              <div className="p-5">
                <ErrorState error={ledgerResult.error} retryHref={`${BASE_PATH}?userId=${encodeURIComponent(userId)}`} />
              </div>
            )}
          </Panel>

          <Panel title="Coin lots" description="Where the balance came from. Spending draws from lots; refunds take back from the purchase's own lots.">
            <DataTable caption="Coin lots" columns={LOT_COLUMNS} rows={wallet.lots} rowKey={(l) => l.lotId} empty={{ title: 'No coin lots' }} />
          </Panel>

          <Panel title="Open holds" description="Coins reserved for calls in progress; released when the call ends or the hold expires.">
            <DataTable caption="Open holds" columns={HOLD_COLUMNS} rows={wallet.holds} rowKey={(h) => h.holdKey} empty={{ title: 'No open holds' }} />
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel title="Administrative adjustment" description="For corrections and goodwill. Recorded in the coin ledger and the audit log with your account and reason.">
            <div className="p-5">
              <WalletAdjustmentForm userId={wallet.userId} availableCoins={wallet.availableCoins} />
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}

function BucketBadge({ bucket }: { bucket: string }) {
  return <Badge tone={bucket === 'PURCHASED' ? 'info' : 'accent'}>{bucketLabel(bucket)}</Badge>;
}

function Reference({ reference }: { reference: AdminLedgerEntry['reference'] }) {
  if (reference === null) return <span>—</span>;
  if (reference.type === 'PaymentOrder' && reference.id) {
    return (
      <Link href={`/admin/payments/${reference.id}`} prefetch={false} className="font-mono text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
        Payment {reference.id}
      </Link>
    );
  }
  return (
    <span className="text-xs">
      {referenceTypeLabel(reference.type)} <span className="font-mono text-zinc-400">{reference.id}</span>
    </span>
  );
}

const LEDGER_COLUMNS: Column<AdminLedgerEntry>[] = [
  { key: 'when', header: 'When', cell: (e) => <time dateTime={e.createdAt} title={formatDateTime(e.createdAt)}>{formatRelative(e.createdAt)}</time> },
  { key: 'type', header: 'Type', cell: (e) => ledgerTypeLabel(e.type) },
  { key: 'bucket', header: 'Bucket', hideBelow: 'sm', cell: (e) => <BucketBadge bucket={e.bucket} /> },
  {
    key: 'change',
    header: 'Change',
    align: 'right',
    cell: (e) => <span className={e.coins < 0 ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}>{formatCoinDelta(e.coins)}</span>,
  },
  { key: 'after', header: 'Balance after', align: 'right', hideBelow: 'md', cell: (e) => formatCount(e.balanceAfter) },
  { key: 'reference', header: 'Reference', hideBelow: 'md', cell: (e) => <Reference reference={e.reference} /> },
  {
    key: 'who',
    header: 'By / reason',
    hideBelow: 'lg',
    className: 'max-w-xs',
    cell: (e) =>
      e.actorUserId || e.reason ? (
        <span className="block truncate text-xs" title={e.reason ?? undefined}>
          {e.actorUserId ? adminActorLabel(e.actorUserId) : ''}
          {e.reason ? `${e.actorUserId ? ': ' : ''}${e.reason}` : ''}
        </span>
      ) : (
        '—'
      ),
  },
];

const LOT_COLUMNS: Column<AdminWallet['lots'][number]>[] = [
  { key: 'bucket', header: 'Bucket', cell: (l) => <BucketBadge bucket={l.bucket} /> },
  { key: 'remaining', header: 'Remaining', align: 'right', cell: (l) => formatCount(l.remainingCoins) },
  { key: 'original', header: 'Original', align: 'right', hideBelow: 'sm', cell: (l) => formatCount(l.originalCoins) },
  {
    key: 'source',
    header: 'Source',
    cell: (l) =>
      l.paymentOrderId ? (
        <Link href={`/admin/payments/${l.paymentOrderId}`} prefetch={false} className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
          {referenceTypeLabel(l.sourceType)}
        </Link>
      ) : (
        <span className="text-xs">{referenceTypeLabel(l.sourceType)}</span>
      ),
  },
  { key: 'created', header: 'Created', hideBelow: 'md', cell: (l) => formatDateTime(l.createdAt) },
];

const HOLD_COLUMNS: Column<AdminWallet['holds'][number]>[] = [
  { key: 'coins', header: 'Coins', align: 'right', cell: (h) => formatCount(h.coins) },
  { key: 'reference', header: 'For', cell: (h) => (h.referenceType ? `${referenceTypeLabel(h.referenceType)} ${h.referenceId ?? ''}` : '—') },
  { key: 'expires', header: 'Expires', cell: (h) => formatDateTime(h.expiresAt) },
];
