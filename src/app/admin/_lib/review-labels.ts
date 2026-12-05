import type { FilterOption } from '../_components/ui/filters';
import { formatDuration, humanizeEnum } from './format';

/**
 * Console copy for the review modules: filter tabs, the reasons the server gives for blocking a
 * decision, and audit history. Only wording lives here; whether a decision is allowed always comes
 * from the server (`canApprove`, `canDecide`, `canActivate`, gaps).
 */

// ---------------------------------------------------------------------------
// Status filters (values are the endpoints' own `status` query values)
// ---------------------------------------------------------------------------

export const HOST_STATUS_FILTERS: FilterOption[] = [
  { value: null, label: 'Awaiting review' },
  { value: 'RESUBMISSION_REQUIRED', label: 'Resubmission requested' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ALL', label: 'All' },
];

export const KYC_STATUS_FILTERS: FilterOption[] = [
  { value: null, label: 'Awaiting review' },
  { value: 'RESUBMISSION_REQUIRED', label: 'Resubmission requested' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ALL', label: 'All' },
];

export const MONETIZATION_STATUS_FILTERS: FilterOption[] = [
  { value: null, label: 'Pending review' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'ALL', label: 'All' },
];

export const SUBMITTED_SORT_OPTIONS: FilterOption[] = [
  { value: null, label: 'Oldest first' },
  { value: '-submittedAt', label: 'Newest first' },
];

// ---------------------------------------------------------------------------
// Blockers reported by the server
// ---------------------------------------------------------------------------

const APPLICATION_GAPS: Record<string, string> = {
  BIO: 'The bio is missing or too short.',
  LANGUAGES: 'No languages are selected.',
  DATE_OF_BIRTH: 'The applicant has not given a date of birth.',
  MINIMUM_AGE: 'The applicant is under the minimum age.',
};

const MONETIZATION_GAPS: Record<string, string> = {
  APPLICATION_NOT_APPROVED: 'The host application is not approved.',
  KYC_NOT_APPROVED: 'Identity verification (KYC) is not approved.',
  ACCOUNT_RESTRICTED: 'The account is suspended, blocked or deleted.',
  REMOVED_BY_ADMIN: 'An administrator removed this host from discovery.',
  QUALIFICATION_INCOMPLETE: 'Qualification call time is not complete.',
};

export function applicationGapLabel(gap: string): string {
  return APPLICATION_GAPS[gap] ?? humanizeEnum(gap);
}

export function monetizationGapLabel(gap: string): string {
  return MONETIZATION_GAPS[gap] ?? humanizeEnum(gap);
}

/** Every monetization requirement, met unless the server listed it as a gap. */
const MONETIZATION_REQUIREMENTS: { gap: string; label: string }[] = [
  { gap: 'APPLICATION_NOT_APPROVED', label: 'Host application approved' },
  { gap: 'KYC_NOT_APPROVED', label: 'Identity verification (KYC) approved' },
  { gap: 'ACCOUNT_RESTRICTED', label: 'Account in good standing' },
  { gap: 'REMOVED_BY_ADMIN', label: 'Not removed from discovery' },
  { gap: 'QUALIFICATION_INCOMPLETE', label: 'Qualification complete' },
];

export function monetizationRequirementChecks(gaps: readonly string[]): { label: string; ok: boolean; detail?: string }[] {
  const known = new Set(MONETIZATION_REQUIREMENTS.map((r) => r.gap));
  return [
    ...MONETIZATION_REQUIREMENTS.map((r) => ({ label: r.label, ok: !gaps.includes(r.gap), detail: gaps.includes(r.gap) ? monetizationGapLabel(r.gap) : undefined })),
    // A requirement added on the server later still shows, as unmet.
    ...gaps.filter((gap) => !known.has(gap)).map((gap) => ({ label: monetizationGapLabel(gap), ok: false })),
  ];
}

// ---------------------------------------------------------------------------
// KYC documents and qualification
// ---------------------------------------------------------------------------

const DOCUMENT_TYPES: Record<string, string> = {
  IDENTITY_DOCUMENT_FRONT: 'Identity document (front)',
  IDENTITY_DOCUMENT_BACK: 'Identity document (back)',
  SELFIE_WITH_DOCUMENT: 'Selfie with document',
  ADDRESS_PROOF: 'Proof of address',
};

export function documentTypeLabel(type: string): string {
  return DOCUMENT_TYPES[type] ?? humanizeEnum(type);
}

const MIME_LABELS: Record<string, string> = { 'application/pdf': 'PDF', 'image/jpeg': 'JPEG', 'image/png': 'PNG' };

export function mimeTypeLabel(mimeType: string | null | undefined): string {
  if (!mimeType) return '—';
  return MIME_LABELS[mimeType] ?? mimeType;
}

/** 1.2 MB, 340 KB. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const QUALIFICATION_FLAGS: Record<string, string> = {
  TEST_CALL: 'Test call',
  CALL_NOT_COMPLETED: 'Call not completed',
  SELF_CALL: 'Self call',
  NEVER_CONNECTED: 'Never connected',
  INVALID_EVENT_SEQUENCE: 'Invalid event sequence',
  REPEATED_CUSTOMER: 'Repeated customer',
  NEW_CUSTOMER_ACCOUNT: 'New customer account',
};

export function qualificationFlagLabel(flag: string): string {
  return QUALIFICATION_FLAGS[flag] ?? humanizeEnum(flag);
}

/** Completed share of the required qualification time, 0–100. */
export function qualificationPercent(completedSeconds: number, requiredSeconds: number): number {
  if (!Number.isFinite(completedSeconds) || !Number.isFinite(requiredSeconds) || requiredSeconds <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((completedSeconds / requiredSeconds) * 100)));
}

// ---------------------------------------------------------------------------
// Audit history
// ---------------------------------------------------------------------------

export type HistoryEntry = { id: string; at: string; actor: string; action: string; detail?: string };

type AdminAuditHistory = {
  id: string;
  action: string;
  actorId: string | null;
  oldValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  createdAt: string;
};

type KycAuditHistory = {
  id: string;
  action: string;
  actorRole: string;
  actorUserId: string | null;
  documentId: string | null;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
};

const ADMIN_ACTIONS: Record<string, string> = {
  HOST_APPLICATION_APPROVED: 'Application approved',
  HOST_APPLICATION_REJECTED: 'Application rejected',
  HOST_APPLICATION_RESUBMISSION_REQUESTED: 'Resubmission requested',
  HOST_APPLICATION_REOPENED: 'Application reopened',
  MONETIZATION_ACTIVATED: 'Monetization activated',
  MONETIZATION_REJECTED: 'Monetization rejected',
  MONETIZATION_SUSPENDED: 'Monetization suspended',
};

const KYC_ACTIONS: Record<string, string> = {
  UPLOAD_URL_ISSUED: 'Upload link issued',
  DOCUMENT_ADDED: 'Document uploaded',
  DOCUMENT_REPLACED: 'Document replaced',
  DOCUMENT_DELETED: 'Document deleted',
  SUBMITTED: 'Submitted for review',
  RESUBMITTED: 'Resubmitted for review',
  DOCUMENTS_ACCESSED: 'Documents opened for review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  RESUBMISSION_REQUESTED: 'Resubmission requested',
  REOPENED: 'Reopened',
  DOCUMENT_SCAN_CLEAN: 'Document passed malware scan',
  DOCUMENT_INFECTED: 'Document failed malware scan',
  DOCUMENT_SCAN_FAILED: 'Document could not be scanned',
};

/** An administrator, identified by a short form of their user id. */
export function adminActorLabel(actorId: string | null | undefined): string {
  if (!actorId) return 'System';
  return `Administrator ${actorId.length > 10 ? `${actorId.slice(0, 8)}…` : actorId}`;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function statusChange(from: unknown, to: unknown): string | null {
  const a = text(from);
  const b = text(to);
  if (a && b && a !== b) return `${humanizeEnum(a)} → ${humanizeEnum(b)}`;
  return b ? humanizeEnum(b) : null;
}

function joinDetail(parts: (string | null | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => typeof part === 'string' && part !== '');
  return kept.length > 0 ? kept.join(' · ') : undefined;
}

/** Host application and monetization history (AdminAuditLog), newest first. */
export function adminHistoryEntries(history: readonly AdminAuditHistory[]): HistoryEntry[] {
  return [...history].reverse().map((entry) => {
    const reason = text(entry.newValues?.reason);
    const seconds = entry.newValues?.completedSeconds;
    return {
      id: entry.id,
      at: entry.createdAt,
      actor: adminActorLabel(entry.actorId),
      action: ADMIN_ACTIONS[entry.action] ?? humanizeEnum(entry.action),
      detail: joinDetail([
        statusChange(entry.oldValues?.status, entry.newValues?.status),
        typeof seconds === 'number' ? `Qualified time ${formatDuration(seconds)}` : null,
        reason ? `“${reason}”` : null,
      ]),
    };
  });
}

/** KYC history (KYC audit trail), newest first. */
export function kycHistoryEntries(history: readonly KycAuditHistory[]): HistoryEntry[] {
  return [...history].reverse().map((entry) => {
    const metadata = entry.metadata ?? {};
    const documentType = text(metadata.documentType);
    const documentTypes = Array.isArray(metadata.documentTypes) ? metadata.documentTypes.filter((t): t is string => typeof t === 'string') : [];
    const accessed =
      entry.action === 'DOCUMENTS_ACCESSED' && typeof metadata.documentCount === 'number'
        ? `${metadata.documentCount} ${metadata.documentCount === 1 ? 'document' : 'documents'}, ${typeof metadata.linkedDocumentCount === 'number' ? metadata.linkedDocumentCount : 0} viewable`
        : null;
    return {
      id: entry.id,
      at: entry.createdAt,
      actor: entry.actorRole === 'ADMIN' ? adminActorLabel(entry.actorUserId) : entry.actorRole === 'HOST' ? 'Host' : 'System',
      action: KYC_ACTIONS[entry.action] ?? humanizeEnum(entry.action),
      detail: joinDetail([
        statusChange(metadata.fromStatus, metadata.toStatus),
        documentType ? documentTypeLabel(documentType) : null,
        documentTypes.length > 0 ? documentTypes.map(documentTypeLabel).join(', ') : null,
        accessed,
        text(entry.reason) ? `“${entry.reason}”` : null,
      ]),
    };
  });
}
