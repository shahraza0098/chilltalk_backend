import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { hostReviewHandlers } from '@/server/host-review/host-review-routes';
import { ConfirmActionDialog } from '../../../_components/ui/confirm-action-dialog';
import { ActivityTimeline, KeyValueList } from '../../../_components/ui/data-display';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { Callout, CheckList, DecisionPanel } from '../../../_components/ui/review';
import { AdminOnly } from '../../../_components/admin-only';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge, StatusBadge } from '../../../_components/ui/status-badge';
import { formatDate, formatDateTime, formatRelative, humanizeEnum } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';
import { adminActorLabel, adminHistoryEntries, applicationGapLabel, documentTypeLabel } from '../../../_lib/review-labels';
import type { HostApplicationDetail } from '../../../_lib/review-types';

export const metadata: Metadata = { title: 'Host application' };

const BACK = { href: '/admin/hosts', label: 'Host applications' };

export default function HostApplicationPage({ params }: { params: Promise<{ hostId: string }> }) {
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
            <PageHeader title="Host application" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <HostApplication params={params} />
      </Suspense>
    </AdminOnly>
  );
}

async function HostApplication({ params }: { params: Promise<{ hostId: string }> }) {
  const { hostId } = await params;
  const result = await invokeAdminRead<HostApplicationDetail>(hostReviewHandlers.getOne, { path: `/api/admin/hosts/${encodeURIComponent(hostId)}`, params: { hostId } });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Host application" back={BACK} />
        <ErrorState error={result.error} retryHref={`/admin/hosts/${encodeURIComponent(hostId)}`} />
      </>
    );
  }

  const { application, applicant, profile, kyc, checks, canDecide, canApprove, history } = result.data;
  const endpoint = (action: string) => `/api/admin/hosts/${application.hostId}/${action}`;
  const payload = { expectedVersion: application.version };

  return (
    <>
      <PageHeader
        back={BACK}
        title={<span data-sensitive>{applicant?.displayName ?? 'Unknown applicant'}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={application.status} />
            <span>Submitted {formatDateTime(application.submittedAt)}</span>
            <span className="font-mono text-xs text-zinc-400">{application.hostId}</span>
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {application.decisionReason ? (
            <Callout tone={application.status === 'REJECTED' ? 'danger' : 'warning'} title={`Decision reason (${humanizeEnum(application.status)})`}>
              {application.decisionReason}
            </Callout>
          ) : null}

          <Panel title="Applicant">
            {applicant === null ? (
              <p className="px-5 py-4 text-sm text-zinc-500">The applicant&apos;s account could not be found.</p>
            ) : (
              <KeyValueList
                items={[
                  { label: 'Name', value: <span data-sensitive>{applicant.displayName}</span> },
                  { label: 'Email', value: <span data-sensitive>{applicant.email ?? '—'}</span> },
                  {
                    label: 'Date of birth',
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        <span data-sensitive>{formatDate(applicant.dateOfBirth)}</span>
                        {applicant.ageVerified ? <Badge tone="success">Age verified</Badge> : <Badge>Age not verified</Badge>}
                      </span>
                    ),
                  },
                  {
                    label: 'Account',
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={applicant.accountStatus} />
                        {applicant.deleted ? <Badge tone="danger">Deleted</Badge> : null}
                      </span>
                    ),
                  },
                  { label: 'Member since', value: formatDate(applicant.memberSince) },
                  { label: 'User id', value: <span className="font-mono text-xs">{applicant.userId}</span> },
                ]}
              />
            )}
          </Panel>

          <Panel title="Profile" description="What the host submitted for their public profile.">
            <div className="flex flex-col gap-5 px-5 py-4 sm:flex-row">
              <div className="shrink-0">
                {profile.profileImageUrl ? (
                  // Short-lived signed link to the private profile-image bucket; not optimized or cached by Next.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    data-sensitive
                    src={profile.profileImageUrl}
                    alt="Profile photo"
                    referrerPolicy="no-referrer"
                    className="size-28 rounded-xl border border-zinc-200 object-cover dark:border-zinc-800"
                  />
                ) : (
                  <div className="flex size-28 items-center justify-center rounded-xl border border-dashed border-zinc-300 text-xs text-zinc-400 dark:border-zinc-700">No photo</div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Bio</p>
                <p data-sensitive className="mt-1 whitespace-pre-line break-words text-sm text-zinc-800 dark:text-zinc-200">
                  {profile.bio ?? <span className="text-zinc-400">No bio</span>}
                </p>
              </div>
            </div>
            <KeyValueList
              items={[
                { label: 'Gender', value: <span data-sensitive>{humanizeEnum(profile.gender)}</span> },
                { label: 'Languages', value: profile.languages.length > 0 ? profile.languages.join(', ') : '—' },
                {
                  label: 'Categories',
                  value:
                    profile.categories.length > 0 ? (
                      <span className="flex flex-wrap gap-1.5">
                        {profile.categories.map((c) => (
                          <Badge key={c.id}>{c.name}</Badge>
                        ))}
                      </span>
                    ) : (
                      '—'
                    ),
                },
              ]}
            />
          </Panel>

          <Panel
            title="Identity verification (KYC)"
            description="Reviewed separately. Approving this application never changes KYC."
            actions={
              kyc ? (
                <Link
                  href={`/admin/kyc/${kyc.applicationId}`}
                  prefetch={false}
                  className="shrink-0 text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                >
                  Open KYC review
                </Link>
              ) : null
            }
          >
            {kyc === null ? (
              <p className="px-5 py-4 text-sm text-zinc-500">The host has not started identity verification.</p>
            ) : (
              <KeyValueList
                items={[
                  { label: 'Status', value: <StatusBadge status={kyc.status} /> },
                  { label: 'Submitted', value: formatDateTime(kyc.submittedAt) },
                  { label: 'Submissions', value: kyc.submissionCount },
                  {
                    label: 'Documents',
                    value:
                      kyc.documents.length === 0 ? (
                        '—'
                      ) : (
                        <ul className="space-y-1">
                          {kyc.documents.map((d) => (
                            <li key={d.id} className="flex flex-wrap items-center gap-2">
                              {documentTypeLabel(d.documentType)} <StatusBadge status={d.status} /> <StatusBadge status={d.scanStatus} />
                            </li>
                          ))}
                        </ul>
                      ),
                  },
                ]}
              />
            )}
          </Panel>
        </div>

        <div className="space-y-6">
          <DecisionPanel
            description="Recorded in the audit log under your account."
            unavailable={
              checks.selfReview
                ? 'You cannot review your own host application.'
                : !canDecide
                  ? `This application is ${humanizeEnum(application.status).toLowerCase()}, so no decision is available.`
                  : !canApprove
                    ? 'Approval is blocked until every check below is met.'
                    : null
            }
          >
            {canDecide ? (
              <>
                <ConfirmActionDialog
                  triggerLabel="Approve"
                  title="Approve host application"
                  description="The applicant becomes an approved host and can appear in discovery once their profile is complete. KYC and monetization are not changed."
                  checklist={['Identity verification (KYC) is approved.', 'The profile, photo and bio meet the content rules.']}
                  endpoint={endpoint('approve')}
                  payload={payload}
                  reason={{ field: 'note', label: 'Internal note', required: false }}
                  confirmLabel="Approve application"
                  successMessage="Application approved."
                  disabled={!canApprove}
                  disabledReason="Approval is blocked until every check is met."
                />
                <ConfirmActionDialog
                  triggerLabel="Request changes"
                  triggerTone="neutral"
                  title="Request resubmission"
                  description="The applicant is asked to correct the application and submit it again. They see the reason you give."
                  endpoint={endpoint('request-resubmission')}
                  payload={payload}
                  reason={{ field: 'reason', label: 'What needs to change', required: true }}
                  confirmLabel="Request resubmission"
                  successMessage="Resubmission requested."
                />
                <ConfirmActionDialog
                  triggerLabel="Reject"
                  triggerTone="danger"
                  title="Reject host application"
                  description="Rejection is final: the applicant cannot apply again unless an administrator reopens the application. They see the reason you give."
                  endpoint={endpoint('reject')}
                  payload={payload}
                  reason={{ field: 'reason', label: 'Reason for rejection', required: true }}
                  confirmText="REJECT"
                  confirmLabel="Reject application"
                  successMessage="Application rejected."
                />
              </>
            ) : null}
          </DecisionPanel>

          <Panel title="Approval checks" description="As evaluated by the server just now.">
            <CheckList
              items={[
                { label: 'KYC approved', ok: checks.kycApproved, detail: checks.kycApproved ? undefined : `KYC is ${humanizeEnum(kyc?.status ?? 'NOT_SUBMITTED').toLowerCase()}.` },
                { label: 'Account in good standing', ok: checks.accountInGoodStanding },
                {
                  label: 'Application complete',
                  ok: checks.applicationComplete,
                  detail: checks.missing.length > 0 ? checks.missing.map(applicationGapLabel).join(' ') : undefined,
                },
                { label: 'Not your own application', ok: !checks.selfReview },
              ]}
            />
          </Panel>

          <Panel title="Review">
            <KeyValueList
              items={[
                { label: 'Version', value: application.version },
                { label: 'Reviewed', value: application.reviewedAt ? <span title={formatDateTime(application.reviewedAt)}>{formatRelative(application.reviewedAt)}</span> : '—' },
                { label: 'Reviewer', value: application.reviewedBy ? adminActorLabel(application.reviewedBy) : '—' },
              ]}
            />
          </Panel>

          <Panel title="History">
            <ActivityTimeline items={adminHistoryEntries(history)} emptyLabel="No review decisions yet." />
          </Panel>
        </div>
      </div>
    </>
  );
}
