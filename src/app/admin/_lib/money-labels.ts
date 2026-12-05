import type { FilterOption } from '../_components/ui/filters';
import { formatCount, formatDateTime, formatPaise, humanizeEnum } from './format';

/**
 * Wording for payments, refunds, wallets and reconciliation. Display only: amounts are formatted,
 * never computed, and what is allowed or owed is always the server's answer.
 */

// ---------------------------------------------------------------------------
// Filters (values are the endpoints' own `status` query values)
// ---------------------------------------------------------------------------

export const PAYMENT_STATUS_FILTERS: FilterOption[] = [
  { value: null, label: 'All' },
  { value: 'SUCCEEDED', label: 'Paid' },
  { value: 'CREATED,PENDING', label: 'Open' },
  { value: 'PARTIALLY_REFUNDED', label: 'Partly refunded' },
  { value: 'REFUNDED', label: 'Refunded' },
  { value: 'FAILED,CANCELLED', label: 'Failed or cancelled' },
];

export const REFUND_STATUS_FILTERS: FilterOption[] = [
  { value: null, label: 'All' },
  { value: 'REQUESTED,PROCESSING', label: 'In progress' },
  { value: 'SUCCEEDED', label: 'Succeeded' },
  { value: 'FAILED,REJECTED', label: 'Failed or rejected' },
];

export const EVENT_FILTERS: FilterOption[] = [
  { value: null, label: 'All events' },
  { value: 'true', label: 'Processing errors' },
];

// ---------------------------------------------------------------------------
// Coin ledger
// ---------------------------------------------------------------------------

const LEDGER_TYPES: Record<string, string> = {
  PURCHASE: 'Purchase',
  BONUS_CREDIT: 'Bonus credit',
  PROMOTIONAL_CREDIT: 'Promotional credit',
  CALL_CHARGE: 'Call charge',
  REFUND: 'Refund',
  EXPIRY: 'Expiry',
  ADMIN_ADJUSTMENT: 'Admin adjustment',
  REVERSAL: 'Reversal',
};

export function ledgerTypeLabel(type: string): string {
  return LEDGER_TYPES[type] ?? humanizeEnum(type);
}

/** Paid coins came with money and can be refunded; bonus coins did not and cannot. */
export function bucketLabel(bucket: string): string {
  return bucket === 'PURCHASED' ? 'Paid coins' : bucket === 'BONUS' ? 'Bonus coins' : humanizeEnum(bucket);
}

/** A server type name in words: "PaymentOrder" → "Payment order". */
export function referenceTypeLabel(type: string): string {
  return humanizeEnum(type.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase());
}

/** A ledger delta as the server recorded it: "+120", "−40". */
export function formatCoinDelta(coins: number): string {
  if (!Number.isFinite(coins)) return '—';
  if (coins === 0) return '0';
  return `${coins > 0 ? '+' : '−'}${formatCount(Math.abs(coins))}`;
}

// ---------------------------------------------------------------------------
// Provider events and journals
// ---------------------------------------------------------------------------

const EVENT_KINDS: Record<string, string> = {
  'payment.captured': 'Payment captured',
  'payment.failed': 'Payment failed',
  'refund.processed': 'Refund processed',
  'refund.failed': 'Refund failed',
};

export function eventKindLabel(kind: string): string {
  return EVENT_KINDS[kind] ?? kind;
}

/**
 * The only payload fields the console shows. Stored payloads are already normalized (identifiers,
 * amount, status), but anything not on this list is never rendered, whatever a future provider stores.
 */
const SAFE_EVENT_FIELDS: { key: string; label: string; format?: (value: string | number | boolean) => string }[] = [
  { key: 'amountPaise', label: 'Amount', format: (v) => (typeof v === 'number' ? formatPaise(v) : '—') },
  { key: 'currency', label: 'Currency' },
  { key: 'providerOrderId', label: 'Provider order' },
  { key: 'providerPaymentId', label: 'Provider payment' },
  { key: 'providerRefundId', label: 'Provider refund' },
  { key: 'failureCode', label: 'Failure code' },
  { key: 'occurredAt', label: 'Occurred', format: (v) => formatDateTime(String(v)) },
];

export function safeEventFields(payload: Record<string, string | number | boolean | null> | null | undefined): { label: string; value: string }[] {
  if (!payload || typeof payload !== 'object') return [];
  const fields: { label: string; value: string }[] = [];
  for (const field of SAFE_EVENT_FIELDS) {
    const value = payload[field.key];
    if (value === null || value === undefined || value === '') continue;
    fields.push({ label: field.label, value: field.format ? field.format(value) : String(value) });
  }
  return fields;
}

/** Journal account codes from src/server/finance/accounting.ts, in words. */
export function accountLabel(code: string): string {
  if (code === 'LIABILITY:CUSTOMER_COINS') return 'Customer prepaid coins (liability)';
  const clearing = /^ASSET:PAYMENT_CLEARING:(.+)$/.exec(code);
  if (clearing) return `Payment clearing, ${clearing[1].toLowerCase()} (asset)`;
  return code;
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

/** Counters of a reconciliation run, in the order the server performs the steps. */
export const RECONCILIATION_COUNTERS: { key: 'ordersChecked' | 'ordersCredited' | 'ordersFailed' | 'ordersCancelled' | 'refundsResubmitted' | 'refundsSettled' | 'holdsReleased' | 'providerErrors'; label: string; changesRecords: boolean }[] = [
  { key: 'ordersChecked', label: 'Open orders checked with the provider', changesRecords: false },
  { key: 'ordersCredited', label: 'Orders found paid and credited', changesRecords: true },
  { key: 'ordersFailed', label: 'Orders found failed', changesRecords: true },
  { key: 'ordersCancelled', label: 'Expired unpaid orders cancelled', changesRecords: true },
  { key: 'refundsResubmitted', label: 'Refunds resubmitted to the provider', changesRecords: true },
  { key: 'refundsSettled', label: 'Refunds settled', changesRecords: true },
  { key: 'holdsReleased', label: 'Expired coin holds released', changesRecords: true },
  { key: 'providerErrors', label: 'Provider errors (retried next run)', changesRecords: false },
];

const INTEGRITY_KINDS: Record<string, string> = {
  WALLET_LEDGER_MISMATCH: 'Wallet balance differs from its ledger',
  WALLET_LOTS_MISMATCH: 'Wallet balance differs from its coin lots',
  WALLET_HOLDS_MISMATCH: 'Held coins differ from open holds',
};

export function integrityKindLabel(kind: string): string {
  return INTEGRITY_KINDS[kind] ?? humanizeEnum(kind);
}

// ---------------------------------------------------------------------------
// Order lifecycle
// ---------------------------------------------------------------------------

type LifecycleInput = {
  order: { createdAt: string; succeededAt: string | null; status: string; failureReason: string | null; expiresAt: string | null; amountPaise: number };
  refunds: { refundId: string; amountPaise: number; status: string; createdAt: string; settledAt: string | null; failureReason: string | null }[];
  events: { eventRowId: string; eventType: string; receivedAt: string; processingError: string | null }[];
};

export type LifecycleEntry = { id: string; at: string; actor: string; action: string; detail?: string };

/** The order's history from the timestamps the server returns, newest first. Nothing is inferred beyond them. */
export function orderLifecycle({ order, refunds, events }: LifecycleInput): LifecycleEntry[] {
  const entries: LifecycleEntry[] = [{ id: 'created', at: order.createdAt, actor: 'Customer', action: 'Order created', detail: formatPaise(order.amountPaise) }];
  if (order.succeededAt) entries.push({ id: 'paid', at: order.succeededAt, actor: 'Payment provider', action: 'Payment captured; coins credited' });
  for (const event of events) {
    entries.push({
      id: `event-${event.eventRowId}`,
      at: event.receivedAt,
      actor: 'Payment provider',
      action: `Event received: ${eventKindLabel(event.eventType)}`,
      detail: event.processingError ? `Processing error: ${event.processingError}` : undefined,
    });
  }
  for (const refund of refunds) {
    entries.push({ id: `refund-${refund.refundId}`, at: refund.createdAt, actor: 'Administrator', action: 'Refund requested', detail: formatPaise(refund.amountPaise) });
    if (refund.settledAt) {
      entries.push({
        id: `refund-settled-${refund.refundId}`,
        at: refund.settledAt,
        actor: 'Payment provider',
        action: refund.status === 'SUCCEEDED' ? 'Refund succeeded' : `Refund ${humanizeEnum(refund.status).toLowerCase()}`,
        detail: refund.failureReason ?? undefined,
      });
    }
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
