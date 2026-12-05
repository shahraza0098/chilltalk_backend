import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { adminKycHandlers } from '@/server/kyc/kyc-routes';
import { KycDocumentViewer } from '../../../_components/kyc-document-viewer';
import { ConfirmActionDialog } from '../../../_components/ui/confirm-action-dialog';
import { ActivityTimeline, KeyValueList } from '../../../_components/ui/data-display';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { Callout, DecisionPanel } from '../../../_components/ui/review';
import { AdminOnly } from '../../../_components/admin-only';
import { DetailSkeleton, ErrorState, PageHeaderSkeleton } from '../../../_components/ui/states';
import { Badge, StatusBadge } from '../../../_components/ui/status-badge';
import { formatDate, formatDateTime, formatRelative, humanizeEnum } from '../../../_lib/format';
import { invokeAdminRead } from '../../../_lib/invoke-admin-read';
import { isViewableMimeType } from '../../../_lib/kyc-document-loader';
import { adminActorLabel, documentTypeLabel, formatBytes, kycHistoryEntries, mimeTypeLabel } from '../../../_lib/review-labels';
import type { KycApplicationDetail, KycDocumentDetail } from '../../../_lib/review-types';

export const metadata: Metadata = { title: 'KYC review' };

const BACK = { href: '/admin/kyc', label: 'KYC' };
/** Statuses awaiting a decision; used only to explain why no decision is offered. */
const AWAITING_REVIEW = new Set(['PENDING', 'UNDER_REVIEW']);

export default function KycApplicationPage({ params }: { params: Promise<{ applicationId: string }> }) {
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
            <PageHeader title="KYC review" back={BACK} />
            <DetailSkeleton />
          </>
        }
      >
        <KycApplication params={params} />
      </Suspense>
    </AdminOnly>
  );
}

async function KycApplication({ params }: { params: Promise<{ applicationId: string }> }) {
  const { applicationId } = await params;
  // The endpoint authorizes the caller, records the access in the KYC audit trail, then issues
  // five-minute links for current documents that passed the malware scan.
  const result = await invokeAdminRead<KycApplicationDetail>(adminKycHandlers.getOne, {
    path: `/api/admin/kyc/${encodeURIComponent(applicationId)}`,
    params: { applicationId },
  });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="KYC review" back={BACK} />
        <ErrorState error={result.error} retryHref={`/admin/kyc/${encodeURIComponent(applicationId)}`} />
      </>
    );
  }

  const { application, host, documents, canDecide, canApprove, history } = result.data;
  const current = documents.filter((d) => d.supersededAt === null);
  const earlier = documents.filter((d) => d.supersededAt !== null);
  const linksExpireAt = current.find((d) => d.downloadUrlExpiresAt !== null)?.downloadUrlExpiresAt ?? null;
  const endpoint = (action: string) => `/api/admin/kyc/${application.id}/${action}`;
  const payload = { expectedVersion: application.version };
  const currentTypes = [...new Set(current.map((d) => d.documentType))];

  return (
    <>
      <PageHeader
        back={BACK}
        title={<span data-sensitive>{host.displayName ?? 'Unknown host'}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={application.status} />
            <span>Submission #{application.submissionCount}</span>
            <span>· Submitted {formatDateTime(application.submittedAt)}</span>
            <span className="font-mono text-xs text-zinc-400">{application.id}</span>
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Callout title="Approving KYC verifies identity only">
            It does not approve the host application and does not activate monetization. Each of those is a separate review.
          </Callout>

          {application.decisionReason ? (
            <Callout tone={application.status === 'REJECTED' ? 'danger' : 'warning'} title={`Decision reason (${humanizeEnum(application.status)})`}>
              {application.decisionReason}
            </Callout>
          ) : null}

          <Panel
            title="Documents"
            description={
              linksExpireAt
                ? `Opening this page was recorded in the KYC audit trail. Viewing links expire ${formatDateTime(linksExpireAt)}; reload for new ones.`
                : 'Opening this page was recorded in the KYC audit trail.'
            }
          >
            {current.length === 0 ? (
              <p className="px-5 py-6 text-sm text-zinc-500">No current documents.</p>
            ) : (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {current.map((document) => (
                  <DocumentRow key={document.id} document={document} />
                ))}
              </ul>
            )}
            {earlier.length > 0 ? (
              <details className="border-t border-zinc-100 dark:border-zinc-800">
                <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
                  Earlier versions ({earlier.length})
                </summary>
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {earlier.map((document) => (
                    <DocumentRow key={document.id} document={document} />
                  ))}
                </ul>
              </details>
            ) : null}
          </Panel>

          <Panel
            title="Host"
            actions={
              host.hostApplicationStatus !== 'NOT_SUBMITTED' ? (
                <Link href={`/admin/hosts/${host.hostProfileId}`} prefetch={false} className="shrink-0 text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                  Open host application
                </Link>
              ) : null
            }
          >
            <KeyValueList
              items={[
                { label: 'Name', value: <span data-sensitive>{host.displayName ?? '—'}</span> },
                { label: 'Date of birth', value: <span data-sensitive>{formatDate(host.dateOfBirth)}</span> },
                { label: 'Account', value: host.accountStatus ? <StatusBadge status={host.accountStatus} /> : '—' },
                { label: 'Host application', value: <StatusBadge status={host.hostApplicationStatus} /> },
                { label: 'Host profile id', value: <span className="font-mono text-xs">{host.hostProfileId}</span> },
              ]}
            />
          </Panel>
        </div>

        <div className="space-y-6">
          <DecisionPanel
            description="Recorded in the KYC audit trail under your account."
            unavailable={
              !canDecide
                ? AWAITING_REVIEW.has(application.status)
                  ? 'You cannot review your own identity verification.'
                  : `This application is ${humanizeEnum(application.status).toLowerCase()}, so no decision is available.`
                : !canApprove
                  ? 'Approval is blocked until every current document has passed the malware scan.'
                  : null
            }
          >
            {canDecide ? (
              <>
                <ConfirmActionDialog
                  triggerLabel="Approve"
                  title="Approve identity verification"
                  description="The host's identity is marked as verified. This does not approve their host application or activate monetization."
                  checklist={[
                    'Each document is legible, unaltered and in date.',
                    'The name and date of birth match the account.',
                    'The selfie shows the same person holding the same document.',
                  ]}
                  endpoint={endpoint('approve')}
                  payload={payload}
                  reason={{ field: 'note', label: 'Internal note', required: false }}
                  confirmLabel="Approve KYC"
                  successMessage="KYC approved."
                  disabled={!canApprove}
                  disabledReason="Every current document must pass the malware scan first."
                />
                <ConfirmActionDialog
                  triggerLabel="Request documents"
                  triggerTone="neutral"
                  title="Request new documents"
                  description="The host is asked to upload the selected documents again. They see the reason you give."
                  endpoint={endpoint('request-resubmission')}
                  payload={payload}
                  choices={{
                    field: 'documentTypes',
                    label: 'Documents to upload again',
                    hint: 'Leave all unselected to request every document.',
                    options: currentTypes.map((type) => ({ value: type, label: documentTypeLabel(type) })),
                  }}
                  reason={{ field: 'reason', label: 'What is wrong', required: true }}
                  confirmLabel="Request documents"
                  successMessage="New documents requested."
                />
                <ConfirmActionDialog
                  triggerLabel="Reject"
                  triggerTone="danger"
                  title="Reject identity verification"
                  description="The host's identity verification is rejected. They see the reason you give."
                  endpoint={endpoint('reject')}
                  payload={payload}
                  reason={{ field: 'reason', label: 'Reason for rejection', required: true }}
                  confirmText="REJECT"
                  confirmLabel="Reject KYC"
                  successMessage="KYC rejected."
                />
              </>
            ) : null}
          </DecisionPanel>

          <Panel title="Review">
            <KeyValueList
              items={[
                { label: 'Version', value: application.version },
                { label: 'Reviewed', value: application.reviewedAt ? <span title={formatDateTime(application.reviewedAt)}>{formatRelative(application.reviewedAt)}</span> : '—' },
                { label: 'Reviewer', value: application.reviewedBy ? adminActorLabel(application.reviewedBy) : '—' },
                {
                  label: 'Requested again',
                  value: application.requestedDocumentTypes.length > 0 ? application.requestedDocumentTypes.map(documentTypeLabel).join(', ') : '—',
                },
              ]}
            />
          </Panel>

          <Panel title="History">
            <ActivityTimeline items={kycHistoryEntries(history)} emptyLabel="No recorded activity." />
          </Panel>
        </div>
      </div>
    </>
  );
}

function DocumentRow({ document }: { document: KycDocumentDetail }) {
  const title = documentTypeLabel(document.documentType);
  const mimeType = isViewableMimeType(document.mimeType) ? document.mimeType : null;
  return (
    <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</p>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          {mimeTypeLabel(document.mimeType)} · {formatBytes(document.sizeBytes)} · Uploaded {formatDateTime(document.uploadedAt)}
          {document.supersededAt ? ` · Replaced ${formatDateTime(document.supersededAt)}` : ''}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={document.status} />
          <StatusBadge status={document.scanStatus} />
          {document.scanStatus !== 'CLEAN' && document.scanDetail ? <Badge tone="danger">{document.scanDetail}</Badge> : null}
        </div>
      </div>
      <div className="shrink-0">
        {document.downloadUrl !== null && mimeType !== null ? (
          <KycDocumentViewer title={title} mimeType={mimeType} link={document.downloadUrl} expiresAt={document.downloadUrlExpiresAt} />
        ) : (
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {document.supersededAt ? 'Replaced: not viewable' : document.scanStatus === 'CLEAN' ? 'Link unavailable' : 'Withheld until scanned clean'}
          </span>
        )}
      </div>
    </li>
  );
}
