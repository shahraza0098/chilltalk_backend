import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminEarningsHandlers } from '@/server/earnings-routes';
import { AdminOnly } from '../../../_components/admin-only';
import { KeyValueList } from '../../../_components/ui/data-display';
import { DataTable, type Column } from '../../../_components/ui/data-table';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { Callout } from '../../../_components/ui/review';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge } from '../../../_components/ui/status-badge';
import { issueLabel, issueMeaning } from '../../../_lib/earnings-labels';
import type { AdminEarningsIssue, AdminEarningsReconciliation } from '../../../_lib/finance-types';
import { formatCount, formatDateTime, formatPaise } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';

export const metadata: Metadata = { title: 'Earnings reconciliation' };

export default function EarningsReconciliationPage() {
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
        title="Earnings reconciliation"
        back={{ href: '/admin/earnings', label: 'Earnings' }}
        description="The backend's own checks of host earnings against call charges, call totals and the ledger. Read-only: it reports, it never corrects. Runs each time this page is opened."
      />
      <Suspense fallback={<DetailSkeleton />}>
        <Reconciliation />
      </Suspense>
    </AdminOnly>
  );
}

async function Reconciliation() {
  const result = await invokeAdminRead<AdminEarningsReconciliation>(adminEarningsHandlers.reconcile, { path: '/api/admin/earnings/reconcile', query: { limit: 500 } });
  if (!result.ok) return <ErrorState error={result.error} retryHref="/admin/earnings/reconciliation" />;
  const { ok, issues, truncated, accounts, reconciliation, checkedAt } = result.data;

  // Issues grouped by host: a count of rows the server returned, not an amount.
  const byHost = [...issues.reduce((m, i) => m.set(i.hostId, (m.get(i.hostId) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-6">
      {ok ? (
        <Callout title="Earnings reconcile">
          Every paid call&apos;s earning matches its charges, its call totals and the ledger, and the host earnings payable account matches outstanding earnings. Checked{' '}
          {formatDateTime(checkedAt)}.
        </Callout>
      ) : (
        <Callout tone="danger" title="Discrepancies found">
          {formatCount(issues.length)} {issues.length === 1 ? 'issue' : 'issues'} on individual calls
          {reconciliation.differencePaise !== 0 ? ` and a ledger difference of ${formatPaise(reconciliation.differencePaise)}` : ''}. Checked {formatDateTime(checkedAt)}.
          {truncated ? ' The list stops at 500 calls; there may be more.' : ''}
        </Callout>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel
          title="Ledger vs earnings (all time)"
          description="Host earnings payable should equal outstanding earnings plus the host share already charged on calls not settled yet."
          actions={reconciliation.differencePaise === 0 ? <Badge tone="success">Agrees</Badge> : <Badge tone="danger">Differs</Badge>}
        >
          <KeyValueList
            items={[
              { label: 'Host earnings payable (ledger)', value: formatPaise(reconciliation.hostEarningsPayablePaise) },
              { label: 'Outstanding earnings', value: formatPaise(reconciliation.outstandingEarningsPaise) },
              { label: 'Host share on unsettled calls', value: formatPaise(reconciliation.unsettledHostChargesPaise) },
              {
                label: 'Difference',
                value: <span className={reconciliation.differencePaise === 0 ? 'font-medium text-emerald-700 dark:text-emerald-300' : 'font-semibold text-red-700 dark:text-red-300'}>{formatPaise(reconciliation.differencePaise)}</span>,
              },
            ]}
          />
        </Panel>

        <Panel title="Accounts call billing posts to (all time)">
          <KeyValueList
            items={[
              { label: 'Host earnings payable', value: `${formatPaise(accounts.hostEarningsPayable.creditPaise)} credited · ${formatPaise(accounts.hostEarningsPayable.debitPaise)} debited` },
              { label: 'Call commission revenue', value: `${formatPaise(accounts.callCommissionRevenue.creditPaise)} credited · ${formatPaise(accounts.callCommissionRevenue.debitPaise)} debited` },
              { label: 'Bonus-coin subsidy', value: `${formatPaise(accounts.bonusCoinSubsidy.debitPaise)} expensed · ${formatPaise(accounts.bonusCoinSubsidy.creditPaise)} credited` },
            ]}
          />
        </Panel>
      </div>

      <Panel title="Expected differences (not discrepancies)">
        <ul className="list-disc space-y-1.5 px-9 py-4 text-sm text-zinc-600 dark:text-zinc-400">
          <li>Free calls (qualification and free host mode) are never charged and never earn: no charges, no earning, no ledger postings. They are not checked here.</li>
          <li>Paid calls that never connected (cancelled or missed) have no charges and no earning either.</li>
          <li>Calls still running or awaiting settlement have charges and ledger postings but no earning yet; their host share is counted separately above.</li>
          <li>
            Ledger commission revenue can differ from the platform share on earnings. The share is priced at the pricing&apos;s coin value; the ledger uses what customers
            actually paid for the coins spent (a package can sell coins below or above that value, and bonus coins brought in no money). Hosts earn on every coin either
            way; if what was paid does not cover the host share, the shortfall is expensed as bonus-coin subsidy.
          </li>
          <li>Payouts are not built, so no earning has been paid out and payable only grows.</li>
        </ul>
      </Panel>

      <Panel title="Issues by call" description={issues.length === 0 ? undefined : 'From the backend checks. Amounts in the detail are paise.'}>
        <DataTable caption="Earnings issues" columns={ISSUE_COLUMNS} rows={issues} rowKey={(i) => `${i.callId}-${i.kind}`} empty={{ title: 'No issues', description: 'No call has a missing or mismatched earning, charge or ledger posting.' }} />
      </Panel>

      {byHost.length > 0 ? (
        <Panel title="Issues by host">
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {byHost.map(([hostId, count]) => (
              <li key={hostId} className="flex items-center justify-between px-5 py-2.5 text-sm">
                <Link href={`/admin/earnings/hosts/${hostId}`} prefetch={false} className="font-mono text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                  {hostId}
                </Link>
                <span>{formatCount(count)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

const ISSUE_COLUMNS: Column<AdminEarningsIssue>[] = [
  {
    key: 'kind',
    header: 'Issue',
    cell: (i) => (
      <div>
        <Badge tone="danger">{issueLabel(i.kind)}</Badge>
        <p className="mt-1 max-w-xs text-xs text-zinc-500">{issueMeaning(i.kind)}</p>
      </div>
    ),
  },
  { key: 'call', header: 'Call', cell: (i) => <span className="font-mono text-xs">{i.callId}</span> },
  {
    key: 'host',
    header: 'Host',
    hideBelow: 'sm',
    cell: (i) => (
      <Link href={`/admin/earnings/hosts/${i.hostId}`} prefetch={false} className="font-mono text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
        {i.hostId}
      </Link>
    ),
  },
  { key: 'detail', header: 'Detail', hideBelow: 'md', className: 'max-w-sm', cell: (i) => <span className="text-xs">{i.detail}</span> },
];
