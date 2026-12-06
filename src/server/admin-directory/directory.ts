import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { discoveryGaps } from '@/server/discovery/discovery-rules';
import type { DiscoveryStore } from '@/server/discovery/discovery-store';
import { toSafeNumber } from '@/server/finance/finance-types';
import { isInGoodStanding } from '@/server/hosts/host-access';
import type { KycAuditAction } from '@/server/kyc/kyc-store';
import type { StoredUser } from '@/server/users/user-store';
import type { AdminAuditRow, AuditFilter, CallRow, DirectoryStore, DirectoryUser, KycAuditRow, UserSearchKind } from './directory-store';

/**
 * Admin directory: read-only views of users and of the audit trails. Personal data is reduced to
 * what an administrator needs to identify an account: email and phone are masked, a date of birth
 * is reported only as present or not, and audit values are filtered through an allow-list.
 * Nothing here changes a record.
 */

export type DirectoryDeps = { directory: DirectoryStore; discovery: Pick<DiscoveryStore, 'loadFacts'> };

const USER_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'BLOCKED'] as const;
const USER_ID = /^[A-Za-z0-9_]{1,64}$/;
const RECENT_CALLS = 10;

function userNotFound(): ApiError {
  return new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
}

const paging = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

// ---------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------

/** "b•••1@gmail.com": enough to recognise an address, not to read it. */
export function maskEmail(email: string | null): string | null {
  if (email === null) return null;
  const at = email.lastIndexOf('@');
  if (at <= 0) return '•••';
  const local = email.slice(0, at);
  const masked = local.length <= 2 ? `${local[0]}•••` : `${local[0]}•••${local[local.length - 1]}`;
  return `${masked}${email.slice(at)}`;
}

/** "•••••••234": the last three digits only. */
export function maskPhone(phone: string | null): string | null {
  if (phone === null) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length <= 3 ? '•••' : `${'•'.repeat(Math.min(digits.length - 3, 9))}${digits.slice(-3)}`;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/**
 * How a search term is matched: an id (user or Clerk id, exact), an email or a phone number (exact,
 * case-insensitive for email), otherwise part of the display name.
 */
export function classifySearch(term: string): { kind: UserSearchKind; term: string } {
  if (term.includes('@')) return { kind: 'email', term };
  const compact = term.replace(/[\s()-]/g, '');
  if (/^\+?\d{7,15}$/.test(compact)) return { kind: 'phone', term: compact };
  if (/^user_[A-Za-z0-9]{8,}$/.test(term) || /^[a-z0-9]{20,32}$/.test(term)) return { kind: 'id', term };
  return { kind: 'name', term };
}

export const userListQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  status: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '' || value === 'ALL') return undefined;
      const statuses = [...new Set(value.split(','))];
      if (statuses.some((s) => !(USER_STATUSES as readonly string[]).includes(s))) {
        ctx.addIssue({ code: 'custom', message: `Unknown status. Use ALL or any of ${USER_STATUSES.join(', ')}.` });
        return z.NEVER;
      }
      return statuses as (typeof USER_STATUSES)[number][];
    }),
  role: z.enum(['CUSTOMER', 'ADMIN']).optional(),
  kind: z.enum(['host', 'customer']).optional(),
  sort: z.enum(['-createdAt', 'createdAt', 'name']).default('-createdAt'),
  ...paging,
});

function toListUser(user: DirectoryUser) {
  return {
    userId: user.id,
    displayName: user.name,
    email: maskEmail(user.email),
    role: user.role,
    status: user.status,
    deleted: user.deletedAt !== null,
    createdAt: user.createdAt.toISOString(),
    host: user.hostProfile === null ? null : { hostId: user.hostProfile.id, applicationStatus: user.hostProfile.verificationStatus, isApproved: user.hostProfile.isApproved },
  };
}

export async function listUsers(deps: DirectoryDeps, _admin: StoredUser, query: z.output<typeof userListQuerySchema>) {
  const { rows, total } = await deps.directory.listUsers({
    search: query.q === undefined ? undefined : classifySearch(query.q),
    statuses: query.status,
    role: query.role,
    kind: query.kind,
    sort: query.sort,
    limit: query.pageSize,
    offset: (query.page - 1) * query.pageSize,
  });
  return { items: rows.map(toListUser), page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) };
}

function toCall(call: CallRow, userId: string) {
  return {
    callId: call.id,
    role: call.customerId === userId ? ('CUSTOMER' as const) : ('HOST' as const),
    callType: call.callType,
    status: call.status,
    billingMode: call.billingMode,
    requestedAt: call.requestedAt.toISOString(),
    durationSeconds: call.durationSeconds,
    chargedCoins: toSafeNumber(call.totalChargedCoins),
    endReason: call.endReason,
  };
}

/**
 * One account: profile (masked), status, what it can do as a customer and as a host, host / KYC /
 * monetization summary and recent calls. The wallet and payments are read from their own admin
 * endpoints by the console.
 */
export async function getUser(deps: DirectoryDeps, _admin: StoredUser, userId: string) {
  if (!USER_ID.test(userId)) throw userNotFound();
  const user = await deps.directory.findUser(userId);
  if (user === null) throw userNotFound();
  const host = await deps.directory.findHostSummary(user.id);
  const calls = await deps.directory.listCalls(user.id, host?.hostId ?? null, RECENT_CALLS);
  const facts = host === null ? undefined : (await deps.discovery.loadFacts([host.hostId])).get(host.hostId);
  const gaps = facts === undefined ? [] : discoveryGaps(facts);

  return {
    user: {
      userId: user.id,
      displayName: user.name,
      email: maskEmail(user.email),
      phone: maskPhone(user.phone),
      dateOfBirthProvided: user.dateOfBirth !== null,
      ageVerified: user.ageVerifiedAt !== null,
      role: user.role,
      status: user.status,
      deleted: user.deletedAt !== null,
      deletedAt: user.deletedAt?.toISOString() ?? null,
      createdAt: user.createdAt.toISOString(),
    },
    capabilities: {
      customer: { accountInGoodStanding: isInGoodStanding(user) },
      host:
        host === null
          ? null
          : {
              applicationApproved: host.verificationStatus === 'APPROVED' && host.isApproved,
              kycApproved: host.kyc?.status === 'APPROVED',
              discoverable: facts !== undefined && gaps.length === 0,
              discoveryGaps: gaps,
              monetizationActive: host.monetization?.status === 'ACTIVE',
            },
    },
    host:
      host === null
        ? null
        : {
            hostId: host.hostId,
            applicationStatus: host.verificationStatus,
            isApproved: host.isApproved,
            submittedAt: host.applicationSubmittedAt?.toISOString() ?? null,
            reviewedAt: host.applicationReviewedAt?.toISOString() ?? null,
            removedFromDiscovery: host.discoveryHiddenAt !== null,
            kyc: host.kyc === null ? null : { applicationId: host.kyc.id, status: host.kyc.status },
            monetization: host.monetization === null ? null : { status: host.monetization.status },
            rating: { average: host.averageRating, count: host.totalRatings },
          },
    calls: { asCustomer: calls.asCustomer, asHost: calls.asHost, recent: calls.rows.map((c) => toCall(c, user.id)) },
  };
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export const AUDIT_CATEGORIES = ['FINANCIAL', 'HOST_REVIEW', 'MONETIZATION', 'CONFIGURATION', 'ACCESS', 'KYC'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number] | 'OTHER';

/** AdminAuditLog actions by category. KYC decisions live in their own trail (HostKycAuditEvent). */
const ADMIN_ACTION_CATEGORIES: Record<Exclude<AuditCategory, 'KYC' | 'OTHER'>, readonly string[]> = {
  FINANCIAL: ['WALLET_ADJUSTED', 'REFUND_REQUESTED', 'PAYMENT_RECONCILIATION_RUN'],
  HOST_REVIEW: [
    'HOST_APPLICATION_APPROVED',
    'HOST_APPLICATION_REJECTED',
    'HOST_APPLICATION_RESUBMISSION_REQUESTED',
    'HOST_APPLICATION_REOPENED',
    'HOST_PROFILE_CHANGES_APPROVED',
    'HOST_PROFILE_CHANGES_REJECTED',
    'HOST_DISCOVERY_HIDDEN',
    'HOST_DISCOVERY_RESTORED',
  ],
  MONETIZATION: ['MONETIZATION_ACTIVATED', 'MONETIZATION_REJECTED', 'MONETIZATION_SUSPENDED'],
  CONFIGURATION: ['PRICING_UPDATED', 'COIN_PACKAGE_CREATED', 'COIN_PACKAGE_UPDATED'],
  ACCESS: ['ADMIN_ROLE_GRANTED', 'ADMIN_ROLE_REVOKED', 'ADMIN_ROLE_CONFIRMED', 'ADMIN_ACCESS_DENIED_RESTRICTED'],
};

const KYC_ACTIONS: readonly KycAuditAction[] = [
  'UPLOAD_URL_ISSUED',
  'DOCUMENT_ADDED',
  'DOCUMENT_REPLACED',
  'DOCUMENT_DELETED',
  'SUBMITTED',
  'RESUBMITTED',
  'DOCUMENTS_ACCESSED',
  'APPROVED',
  'REJECTED',
  'RESUBMISSION_REQUESTED',
  'REOPENED',
  'DOCUMENT_SCAN_CLEAN',
  'DOCUMENT_INFECTED',
  'DOCUMENT_SCAN_FAILED',
];

export function categoryOf(action: string): AuditCategory {
  for (const [category, actions] of Object.entries(ADMIN_ACTION_CATEGORIES)) if (actions.includes(action)) return category as AuditCategory;
  return 'OTHER';
}

/**
 * The only stored values an audit view returns. Anything else (an auth provider id, the provisioning
 * operator's environment, a field a future change adds) is counted, never shown.
 */
const ADMIN_VALUE_FIELDS = new Set([
  'status', 'isApproved', 'version', 'reason', 'role', 'hidden', 'kycStatus', 'completedSeconds',
  'applicantUserId', 'hostUserId', 'customerUserId',
  'name', 'pricePaise', 'coins', 'bonusCoins', 'sortOrder', 'effectiveFrom', 'effectiveUntil',
  'audioCoinsPerMinute', 'videoCoinsPerMinute', 'coinValuePaise', 'platformCommissionBps', 'billingIntervalSeconds',
  'direction', 'operationKey', 'amountPaise', 'refundId', 'purchasedCoinsReversed', 'bonusCoinsReversed',
  'ordersChecked', 'ordersCredited', 'ordersFailed', 'ordersCancelled', 'refundsResubmitted', 'refundsSettled', 'holdsReleased', 'integrityIssues',
]);
const KYC_VALUE_FIELDS = new Set([
  'documentType', 'documentTypes', 'mimeType', 'sizeBytes', 'replacedDocumentIds', 'submission', 'fromStatus', 'toStatus', 'version',
  'documentCount', 'linkedDocumentCount', 'withheldDocumentCount', 'attempt', 'engine',
]);

type AuditValue = string | number | boolean | null | string[];

function cleanValue(value: unknown): AuditValue | undefined {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value.slice(0, 20).map((v) => v.slice(0, 100));
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Allowed fields as before/after pairs (reason is reported separately), plus how many were withheld. */
export function filterValues(oldValues: unknown, newValues: unknown, allowed: ReadonlySet<string>) {
  const before = asRecord(oldValues);
  const after = asRecord(newValues);
  const changes: { field: string; before: AuditValue | null; after: AuditValue | null }[] = [];
  let omittedFields = 0;
  for (const field of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    if (field === 'reason') continue;
    const b = field in before ? cleanValue(before[field]) : null;
    const a = field in after ? cleanValue(after[field]) : null;
    if (!allowed.has(field) || b === undefined || a === undefined) {
      omittedFields++;
      continue;
    }
    changes.push({ field, before: b, after: a });
  }
  return { changes, omittedFields };
}

function reasonOf(values: unknown): string | null {
  const reason = asRecord(values).reason;
  return typeof reason === 'string' && reason.trim() !== '' ? reason : null;
}

/** A calendar day in India Standard Time, as the console shows dates. */
const day = z.iso.date();

export const auditQuerySchema = z
  .strictObject({
    category: z.enum(AUDIT_CATEGORIES).optional(),
    action: z.string().regex(/^[A-Z_]{3,64}$/, 'Unknown action.').optional(),
    actorId: z.string().regex(USER_ID, 'Invalid actor id.').optional(),
    entityType: z.string().regex(/^[A-Za-z]{2,40}$/, 'Invalid entity type.').optional(),
    entityId: z.string().regex(/^[A-Za-z0-9_:-]{1,64}$/, 'Invalid entity id.').optional(),
    from: day.optional(),
    to: day.optional(),
    ...paging,
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, { message: '"to" must not be before "from".', path: ['to'] });

const istStart = (date: string) => new Date(`${date}T00:00:00+05:30`);

export async function listAuditLog(deps: DirectoryDeps, _admin: StoredUser, query: z.output<typeof auditQuerySchema>) {
  const window = {
    from: query.from === undefined ? undefined : istStart(query.from),
    to: query.to === undefined ? undefined : new Date(istStart(query.to).getTime() + 86_400_000),
  };
  const paged = { limit: query.pageSize, offset: (query.page - 1) * query.pageSize };
  const empty = { items: [], page: query.page, pageSize: query.pageSize, total: 0, totalPages: 0, source: query.category === 'KYC' ? 'KYC' : 'ADMIN' };

  if (query.category === 'KYC') {
    if (query.action !== undefined && !(KYC_ACTIONS as readonly string[]).includes(query.action)) return empty;
    const filter: AuditFilter = { actions: query.action === undefined ? undefined : [query.action], actorId: query.actorId, entityId: query.entityId, ...window, ...paged };
    const { rows, total } = await deps.directory.listKycAudit(filter);
    const names = await deps.directory.findNames(rows.filter((r) => r.actorRole === 'ADMIN').map((r) => r.actorUserId));
    return { ...empty, items: rows.map((r) => toKycEntry(r, names)), total, totalPages: Math.ceil(total / query.pageSize) };
  }

  let actions: string[] | undefined;
  if (query.category !== undefined) actions = [...ADMIN_ACTION_CATEGORIES[query.category]];
  if (query.action !== undefined) actions = actions === undefined ? [query.action] : actions.filter((a) => a === query.action);
  if (actions !== undefined && actions.length === 0) return empty;
  const { rows, total } = await deps.directory.listAdminAudit({ actions, actorId: query.actorId, entityType: query.entityType, entityId: query.entityId, ...window, ...paged });
  const names = await deps.directory.findNames(rows.map((r) => r.adminId));
  return { ...empty, items: rows.map((r) => toAdminEntry(r, names)), total, totalPages: Math.ceil(total / query.pageSize) };
}

type Names = Map<string, { name: string; role: string }>;

function actor(id: string, names: Names, role: string) {
  const known = names.get(id);
  // Names are shown for administrators only; anyone else is identified by role and id.
  return { id, role, name: known && known.role === 'ADMIN' ? known.name : null };
}

function toAdminEntry(row: AdminAuditRow, names: Names) {
  const { changes, omittedFields } = filterValues(row.oldValues, row.newValues, ADMIN_VALUE_FIELDS);
  return {
    entryId: row.id,
    source: 'ADMIN' as const,
    category: categoryOf(row.action),
    action: row.action,
    actor: actor(row.adminId, names, 'ADMIN'),
    entity: { type: row.entityType, id: row.entityId },
    documentId: null,
    reason: reasonOf(row.newValues),
    changes,
    omittedFields,
    createdAt: row.createdAt.toISOString(),
  };
}

function toKycEntry(row: KycAuditRow, names: Names) {
  const { changes, omittedFields } = filterValues(null, row.metadata, KYC_VALUE_FIELDS);
  return {
    entryId: row.id,
    source: 'KYC' as const,
    category: 'KYC' as const,
    action: row.action,
    actor: actor(row.actorUserId, names, row.actorRole),
    entity: { type: 'HostKycApplication', id: row.applicationId },
    documentId: row.documentId,
    reason: row.reason,
    changes,
    omittedFields,
    createdAt: row.createdAt.toISOString(),
  };
}
