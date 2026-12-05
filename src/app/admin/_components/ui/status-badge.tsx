import { humanizeEnum } from '../../_lib/format';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'accent';

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-zinc-100 text-zinc-700 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700',
  info: 'bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/30',
  success: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/30',
  warning: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30',
  danger: 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-500/10 dark:text-red-300 dark:ring-red-500/30',
  accent: 'bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-500/30',
};

/** Default tones for the statuses used across the backend's enums. */
const STATUS_TONES: Record<string, BadgeTone> = {
  ACTIVE: 'success',
  APPROVED: 'success',
  SUCCEEDED: 'success',
  CLEAN: 'success',
  PAID: 'success',
  AVAILABLE: 'success',
  RESOLVED: 'success',
  PENDING: 'warning',
  PENDING_REVIEW: 'warning',
  UNDER_REVIEW: 'info',
  REQUESTED: 'warning',
  PROCESSING: 'info',
  CREATED: 'neutral',
  DRAFT: 'neutral',
  NOT_SUBMITTED: 'neutral',
  RESUBMISSION_REQUIRED: 'accent',
  PARTIALLY_REFUNDED: 'accent',
  REFUNDED: 'accent',
  REJECTED: 'danger',
  FAILED: 'danger',
  SUSPENDED: 'danger',
  BLOCKED: 'danger',
  INFECTED: 'danger',
  REVERSED: 'danger',
  PENDING_SCAN: 'warning',
  SCANNING: 'info',
  SCAN_FAILED: 'danger',
  NOT_STARTED: 'neutral',
  QUALIFYING: 'info',
  QUALIFICATION_COMPLETED: 'success',
  CANCELLED: 'neutral',
  INACTIVE: 'neutral',
  DISMISSED: 'neutral',
};

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}>{children}</span>;
}

/** A status enum value as a coloured, human-readable badge. */
export function StatusBadge({ status, tone }: { status: string; tone?: BadgeTone }) {
  return <Badge tone={tone ?? STATUS_TONES[status] ?? 'neutral'}>{humanizeEnum(status)}</Badge>;
}
