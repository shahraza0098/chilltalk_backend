import type { FilterOption } from '../_components/ui/filters';
import { formatBps, formatDateTime, formatPaise, humanizeEnum } from './format';

/** Wording for the audit log. Display only: the entries themselves are never changed. */

export const AUDIT_CATEGORY_FILTERS: FilterOption[] = [
  { value: null, label: 'All admin actions' },
  { value: 'FINANCIAL', label: 'Financial' },
  { value: 'HOST_REVIEW', label: 'Host review' },
  { value: 'MONETIZATION', label: 'Monetization' },
  { value: 'CONFIGURATION', label: 'Configuration' },
  { value: 'ACCESS', label: 'Admin access' },
  { value: 'KYC', label: 'KYC trail' },
];

const CATEGORY_LABELS: Record<string, string> = {
  FINANCIAL: 'Financial',
  HOST_REVIEW: 'Host review',
  MONETIZATION: 'Monetization',
  CONFIGURATION: 'Configuration',
  ACCESS: 'Admin access',
  KYC: 'KYC',
  OTHER: 'Other',
};

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? humanizeEnum(category);
}

const ACTION_LABELS: Record<string, string> = {
  WALLET_ADJUSTED: 'Wallet adjusted',
  REFUND_REQUESTED: 'Refund requested',
  PAYMENT_RECONCILIATION_RUN: 'Payment reconciliation run',
  PRICING_UPDATED: 'Pricing version created',
  COIN_PACKAGE_CREATED: 'Coin package created',
  COIN_PACKAGE_UPDATED: 'Coin package updated',
  ADMIN_ROLE_GRANTED: 'Admin role granted',
  ADMIN_ROLE_REVOKED: 'Admin role revoked',
  ADMIN_ROLE_CONFIRMED: 'Admin role confirmed',
  ADMIN_ACCESS_DENIED_RESTRICTED: 'Restricted admin refused',
  HOST_DISCOVERY_HIDDEN: 'Host removed from discovery',
  HOST_DISCOVERY_RESTORED: 'Host restored to discovery',
  DOCUMENTS_ACCESSED: 'Documents opened for review',
  UPLOAD_URL_ISSUED: 'Upload link issued',
  DOCUMENT_SCAN_CLEAN: 'Document passed malware scan',
  DOCUMENT_INFECTED: 'Document failed malware scan',
  DOCUMENT_SCAN_FAILED: 'Document could not be scanned',
};

export function auditActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? humanizeEnum(action);
}

/** Where an audited record lives in the console, when it has a page there. */
export function auditEntityHref(type: string, id: string): string | null {
  const enc = encodeURIComponent(id);
  switch (type) {
    case 'HostProfile':
      return `/admin/hosts/${enc}`;
    case 'HostMonetization':
      return `/admin/monetization/${enc}`;
    case 'HostKycApplication':
      return `/admin/kyc/${enc}`;
    case 'PaymentOrder':
      return id === 'reconciliation' ? '/admin/reconciliation' : `/admin/payments/${enc}`;
    case 'CoinPackage':
      return `/admin/coin-packages/${enc}`;
    case 'CoinWallet':
      return `/admin/wallets?userId=${enc}`;
    case 'User':
      return `/admin/users/${enc}`;
    case 'PricingVersion':
      return '/admin/pricing';
    default:
      return null;
  }
}

const FIELD_LABELS: Record<string, string> = {
  amountPaise: 'Amount',
  pricePaise: 'Price',
  coinValuePaise: 'Coin value',
  platformCommissionBps: 'Platform commission',
  audioCoinsPerMinute: 'Audio rate (coins/min)',
  videoCoinsPerMinute: 'Video rate (coins/min)',
  billingIntervalSeconds: 'Billing interval (s)',
  purchasedCoinsReversed: 'Paid coins taken back',
  bonusCoinsReversed: 'Bonus coins taken back',
  applicantUserId: 'Applicant user',
  customerUserId: 'Customer user',
  hostUserId: 'Host user',
  operationKey: 'Operation key',
  integrityIssues: 'Integrity issues',
};

export function auditFieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? humanizeEnum(field.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase());
}

/** A stored value for display: money and rates formatted, dates in IST, the rest as recorded. */
export function formatAuditValue(field: string, value: string | number | boolean | null | string[]): string {
  if (value === null) return '—';
  if (Array.isArray(value)) return value.length === 0 ? '—' : value.join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number' && /Paise$/.test(field)) return formatPaise(value);
  if (typeof value === 'number' && /Bps$/.test(field)) return formatBps(value);
  if (typeof value === 'string' && /^(effectiveFrom|effectiveUntil)$/.test(field)) return formatDateTime(value);
  if (typeof value === 'string' && /^[A-Z][A-Z_]+$/.test(value)) return humanizeEnum(value);
  return String(value);
}
