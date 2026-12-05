import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminMonetizationHandlers } from '@/server/marketplace-routes';
import { ConfirmActionDialog } from '../../../_components/ui/confirm-action-dialog';
import { ActivityTimeline, KeyValueList, StatTile } from '../../../_components/ui/data-display';
import { DataTable, type Column } from '../../../_components/ui/data-table';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { CheckList, DecisionPanel, ProgressBar } from '../../../_components/ui/review';
import { AdminOnly } from '../../../_components/admin-only';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge, StatusBadge } from '../../../_components/ui/status-badge';
import { formatCount, formatDateTime, formatDuration, formatRelative, humanizeEnum } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';
import { adminActorLabel, adminHistoryEntries, monetizationRequirementChecks, qualificationFlagLabel, qualificationPercent } from '../../../_lib/review-labels';
import type { MonetizationDetail } from '../../../_lib/review-types';

export const metadata: Metadata = { title: 'Monetization review' };

const BACK = { href: '/admin/monetization', label: 'Monetization' };

type RecentCall = MonetizationDetail['qualification']['recentCalls'][number];

export default function MonetizationReviewPage({ params }: { params: Promise<{ hostId: string }> }) {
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
            <PageHeader title="Monetization review" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <MonetizationReview params={params} />
      </Suspense>
    </AdminOnly>
  );
}

async function MonetizationReview({ params }: { params: Promise<{ hostId: string }> }) {
  const { hostId } = await params;
  const result = await invokeAdminRead<MonetizationDetail>(adminMonetizationHandlers.getOne, {
    path: `/api/admin/monetization/${encodeURIComponent(hostId)}`,
    params: { hostId },
  });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Monetization review" back={BACK} />
        <ErrorState error={result.error} retryHref={`/admin/monetization/${encodeURIComponent(hostId)}`} />
      </>
    );
  }

  const { host, monetization, qualification, checks, canActivate, canReject, history } = result.data;
  const percent = qualificationPercent(qualification.completedSeconds, qualification.requiredSeconds);
  const endpoint = (action: string) => `/api/admin/monetization/${host.hostId}/${action}`;
  const payload = monetization ? { expectedVersion: monetization.version } : {};
  const reactivation = monetization?.status === 'SUSPENDED';
  const { summary } = qualification;

  return (
    <>
      <PageHeader
        back={BACK}
        title={<span data-sensitive>{host.displayName}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {monetization ? <StatusBadge status={monetization.status} /> : <Badge>No request</Badge>}
            {monetization?.requestedAt ? <span>Requested {formatDateTime(monetization.requestedAt)}</span> : null}
            <span className="font-mono text-xs text-zinc-400">{host.hostId}</span>
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* KYC and monetization are separate decisions; show both side by side so they are not confused. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Identity verification (KYC)</p>
              <div className="mt-2">
                <StatusBadge status={host.kycStatus} />
              </div>
              <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Confirms who the host is. Decided on the KYC review; a requirement for monetization.</p>
            </div>
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-5 shadow-xs dark:border-indigo-500/30 dark:bg-indigo-500/5">
              <p className="text-xs font-medium uppercase tracking-wide text-indigo-700 dark:text-indigo-300">Monetization</p>
              <div className="mt-2">{monetization ? <StatusBadge status={monetization.status} /> : <Badge>Not requested</Badge>}</div>
              <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                Lets the host earn from paid calls made after activation. Decided here; it never changes KYC, wallets or past calls.
              </p>
            </div>
          </div>

          {monetization?.decisionReason ? (
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm dark:border-zinc-800 dark:bg-zinc-900">
              <p className="font-medium">Last decision note ({humanizeEnum(monetization.status)})</p>
              <p className="mt-1 text-zinc-600 dark:text-zinc-400">{monetization.decisionReason}</p>
            </div>
          ) : null}

          <Panel title="Qualification" description="Verified call time from settled calls, as measured by the server.">
            <div className="px-5 py-4">
              <div className="flex items-baseline justify-between gap-4">
                <p className="text-sm text-zinc-900 dark:text-zinc-100">
                  <span className="text-lg font-semibold tabular-nums">{formatDuration(qualification.completedSeconds)}</span>
                  <span className="text-zinc-500"> of {formatDuration(qualification.requiredSeconds)} required</span>
                </p>
                <StatusBadge status={qualification.status} />
              </div>
              <div className="mt-3">
                <ProgressBar percent={percent} label="Qualification progress" />
              </div>
              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                {qualification.remainingSeconds > 0 ? `${formatDuration(qualification.remainingSeconds)} remaining.` : 'Required time reached.'}
                {qualification.completedAt ? ` Completed ${formatDateTime(qualification.completedAt)}.` : ''}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 border-t border-zinc-100 px-5 py-4 sm:grid-cols-4 dark:border-zinc-800">
              <StatTile label="Settled calls" value={formatCount(summary.settledCalls)} />
              <StatTile label="Counted calls" value={formatCount(summary.countedCalls)} />
              <StatTile label="Distinct customers" value={formatCount(summary.distinctCustomers)} />
              <StatTile
                label="Flagged calls"
                value={formatCount(summary.flaggedCalls)}
                tone={summary.flaggedCalls > 0 ? 'attention' : 'neutral'}
                hint={summary.topCustomerSeconds > 0 ? `Top customer: ${formatDuration(summary.topCustomerSeconds)}` : undefined}
              />
            </div>
          </Panel>

          <Panel title="Recent qualifying calls" description="The latest 50 settled calls, with the server's fraud and quality flags.">
            <DataTable
              caption="Recent qualifying calls"
              columns={CALL_COLUMNS}
              rows={qualification.recentCalls}
              rowKey={(row) => row.callId}
              empty={{ title: 'No settled calls yet' }}
            />
          </Panel>
        </div>

        <div className="space-y-6">
          <DecisionPanel
            description="Recorded in the audit log under your account. Activation creates no wallet, coin or earning records."
            unavailable={
              checks.selfReview
                ? 'You cannot decide monetization for your own host profile.'
                : monetization === null
                  ? 'This host has not requested monetization.'
                  : monetization.status === 'ACTIVE'
                    ? 'Monetization is active.'
                    : monetization.status === 'REJECTED'
                      ? 'This request was rejected. The host can ask for review again.'
                      : !canActivate
                        ? 'Activation is blocked until every requirement below is met.'
                        : null
            }
          >
            {!checks.selfReview && (monetization?.status === 'PENDING_REVIEW' || monetization?.status === 'SUSPENDED') ? (
              <>
                {(
                  <ConfirmActionDialog
                    triggerLabel={reactivation ? 'Reactivate' : 'Activate'}
                    title={reactivation ? 'Reactivate monetization' : 'Activate monetization'}
                    description="The host starts earning from paid calls made from now on. KYC, the host application, wallets and past calls are not changed."
                    checklist={[
                      'Identity verification (KYC) is approved; that alone does not activate monetization.',
                      'The qualifying calls look genuine: check the flags and repeated customers.',
                    ]}
                    endpoint={endpoint('activate')}
                    payload={payload}
                    reason={{ field: 'note', label: 'Internal note', required: false }}
                    confirmText="ACTIVATE"
                    confirmLabel={reactivation ? 'Reactivate monetization' : 'Activate monetization'}
                    successMessage="Monetization activated."
                    disabled={!canActivate}
                    disabledReason="Every requirement must be met first."
                  />
                )}
                {canReject ? (
                  <ConfirmActionDialog
                    triggerLabel="Reject"
                    triggerTone="danger"
                    title="Reject monetization request"
                    description="The request is declined. The host sees the reason and can ask again once the issue is fixed."
                    endpoint={endpoint('reject')}
                    payload={payload}
                    reason={{ field: 'reason', label: 'Reason', required: true }}
                    confirmLabel="Reject request"
                    successMessage="Monetization request rejected."
                  />
                ) : null}
              </>
            ) : null}
          </DecisionPanel>

          <Panel title="Requirements" description="As evaluated by the server just now.">
            <CheckList items={[...monetizationRequirementChecks(checks.gaps), { label: 'Not your own host profile', ok: !checks.selfReview }]} />
          </Panel>

          <Panel
            title="Host"
            actions={
              host.applicationStatus !== 'NOT_SUBMITTED' ? (
                <Link href={`/admin/hosts/${host.hostId}`} prefetch={false} className="shrink-0 text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                  Open application
                </Link>
              ) : null
            }
          >
            <KeyValueList
              items={[
                { label: 'Application', value: <StatusBadge status={host.applicationStatus} /> },
                { label: 'Account', value: host.accountInGoodStanding ? 'Good standing' : <StatusBadge status={host.accountStatus} tone="danger" /> },
                { label: 'Discovery', value: host.removedFromDiscovery ? <Badge tone="danger">Removed by admin</Badge> : 'Listed' },
                { label: 'Activated', value: formatDateTime(monetization?.activatedAt) },
                {
                  label: 'Last decision',
                  value: monetization?.decidedAt ? (
                    <span title={formatDateTime(monetization.decidedAt)}>
                      {formatRelative(monetization.decidedAt)} · {adminActorLabel(monetization.decidedBy)}
                    </span>
                  ) : (
                    '—'
                  ),
                },
              ]}
            />
          </Panel>

          <Panel title="History">
            <ActivityTimeline items={adminHistoryEntries(history)} emptyLabel="No monetization decisions yet." />
          </Panel>
        </div>
      </div>
    </>
  );
}

const CALL_COLUMNS: Column<RecentCall>[] = [
  { key: 'call', header: 'Call', cell: (row) => <span className="font-mono text-xs">{row.callId}</span> },
  { key: 'customer', header: 'Customer', hideBelow: 'md', cell: (row) => <span className="font-mono text-xs">{row.customerId}</span> },
  { key: 'seconds', header: 'Counted', align: 'right', cell: (row) => formatDuration(row.eligibleSeconds) },
  {
    key: 'flags',
    header: 'Flags',
    cell: (row) =>
      row.flags.length === 0 ? (
        <span className="text-zinc-400">None</span>
      ) : (
        <span className="flex flex-wrap gap-1">
          {row.flags.map((flag) => (
            <Badge key={flag} tone="warning">
              {qualificationFlagLabel(flag)}
            </Badge>
          ))}
        </span>
      ),
  },
  { key: 'verified', header: 'Verified', hideBelow: 'sm', cell: (row) => <time dateTime={row.verifiedAt} title={formatDateTime(row.verifiedAt)}>{formatRelative(row.verifiedAt)}</time> },
];
